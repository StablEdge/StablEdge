/**
 * 文件标签生命周期动作切片（从 `editorStore` 拆出，控制单文件体量）。
 *
 * 打开 / 关闭 / 激活 / 保存 / 还原 / 重载文件标签。内容加载与启动期会话恢复在
 * `editorFileLoad`，磁盘重载在 `editorFileReload`。
 * 文件 IO 全部经 Tauri 安全网关命令（`FS_*`），前端不直接触盘（B1/SEC1）。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { errMsg } from "./editorPersistence";
import { newFileTab, newHomeTab, isFileTab, isBrowserTab, type EditorTab } from "./editorTabs";
import { HOME_TAB_ID } from "../components/editor/constants";
import { closeBrowserWebview } from "./browserTabManager";
import { resolveWorkspacePath } from "./workspacePath";
import type { TabReorderPlacement } from "../shared/ui/WorkspaceTabBar";
import {
  createReloadActions,
  type FileActionsGet as Get,
  type FileActionsSet as Set,
  type ReloadActions,
} from "./editorFileReload";
import { createLoadActions, pinnedFirst, type LoadActions } from "./editorFileLoad";
import { afterFileSaved, isDirtyContent } from "./editorFileSync";
import { clearOfficeDraft } from "../features/office-save/officeDraftStore";
import {
  applyOpenPluginEditor,
  bindPluginInstance,
  forwardPluginEditorSave,
  unbindPluginEditor,
} from "../features/plugin-editors/pluginEditorTabActions";
import {
  guardPluginClose,
  guardPluginRebind,
  guardPluginSwitch,
} from "../features/plugin-editors/pluginEditorLeaveGuard";

export { pinnedFirst };

/** 文件标签生命周期动作子集（并入 `EditorState`）。 */
export interface FileActions extends ReloadActions, LoadActions {
  /**
   * 在编辑器中打开文件；已打开则激活并 stat 核对磁盘，否则追加一个常驻标签。`activate: false` 只建标签、
   * 不切激活项（借标签给编辑器之外的视图用时，避免隐藏的编辑器栏跟着挂同一个文件）。
   */
  openFile: (path: string, options?: OpenFileOptions) => Promise<void>;
  /**
   * 用插件编辑器打开（或把已打开的标签切到该插件）；一个文件只有一个标签、一个实例。
   * 宿主不读正文：文档由 `plugin_editor_open` 读盘后交给插件。
   */
  openPluginEditor: (path: string, pluginId: string, editorId: string) => void;
  /** 插件会话打开后回填实例 id（写回按它定位会话）；绑定已变时忽略。 */
  bindPluginEditorInstance: (path: string, instanceId: string | null) => void;
  /** 解除插件绑定、改用内置编辑器（插件打不开时的兜底）。 */
  openWithBuiltinEditor: (path: string) => Promise<void>;
  /** 打开（或激活已存在的）系统级编辑工作区主页（单例）。 */
  openHome: () => void;
  closeTab: (id: string) => void;
  /** 批量关闭（右键「关闭其他 / 右侧 / 已保存 / 全部」）；筛选规则由调用方决定。 */
  closeTabs: (ids: readonly string[]) => void;
  /** 固定 / 取消固定：固定标签移到最前，取消后放回固定区之后。 */
  togglePinTab: (id: string) => void;
  /** 拖拽重排标签：把 draggedId 移动到 targetId 前 / 后。 */
  reorderTab: (draggedId: string, targetId: string, placement: TabReorderPlacement) => void;
  setActive: (id: string) => void;
  setContent: (path: string, content: string) => void;
  save: (path: string) => Promise<void>;
  revert: (path: string) => void;
  revealRange: (
    path: string,
    startLine: number,
    endLine: number,
    options?: OpenFileOptions,
  ) => void;
}

export interface OpenFileOptions {
  /** 默认 true。 */
  activate?: boolean;
}

function removeTabById(
  tabs: EditorTab[],
  activeKey: string | null,
  id: string,
): { tabs: EditorTab[]; activeKey: string | null } | null {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const nextTabs = tabs.filter((t) => t.id !== id);
  if (nextTabs.length === 0) {
    return { tabs: [newHomeTab()], activeKey: HOME_TAB_ID };
  }
  if (activeKey !== id) return { tabs: nextTabs, activeKey };
  const next = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
  return { tabs: nextTabs, activeKey: next?.id ?? null };
}

function reorderById<T extends { id: string }>(
  items: T[],
  draggedId: string,
  targetId: string,
  placement: TabReorderPlacement,
): T[] {
  const from = items.findIndex((item) => item.id === draggedId);
  const to = items.findIndex((item) => item.id === targetId);
  if (from < 0 || to < 0 || from === to) return items;
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  const targetIndex = next.findIndex((item) => item.id === targetId);
  if (targetIndex < 0) return items;
  next.splice(placement === "after" ? targetIndex + 1 : targetIndex, 0, moved);
  return next;
}

/** 构造文件标签动作切片，复用宿主 store 的 set/get。 */
export function createFileActions(set: Set, get: Get): FileActions {
  const { loadTabContent, ...loadActions } = createLoadActions(set, get);
  // 离开确认后重新执行原动作（方案 §3.4 E4）；切片内自引用，不经宿主 store 的字段子集。
  const actions: FileActions = {
    ...createReloadActions(set, get),
    ...loadActions,

    openFile: async (requestedPath, options) => {
      // 所有入口都在最后一道关口收敛成外部绝对路径：文件搜索会给相对路径，
      // 历史产物可能带 Win32 `\\?\` 前缀，二者都不能直接交给 FS_*。
      const path = resolveWorkspacePath(requestedPath);
      const activate = options?.activate ?? true;
      // 已打开则仅激活（按 path 去重）；否则追加一个常驻标签，允许多文件并存。
      if (activate && guardPluginSwitch(get(), path, () => void get().openFile(path, options))) {
        return;
      }
      const existing = get().tabs.find((t) => isFileTab(t) && t.path === path);
      if (existing && isFileTab(existing)) {
        if (activate) set({ activeKey: path });
        // 恢复留下的未加载标签主动打开即加载；已加载的 stat 核对磁盘，变了才重读（dirty 不覆盖）。
        await (existing.deferred !== null ? loadTabContent(path) : get().syncFromDisk(path));
        return;
      }
      const tab = newFileTab(path);
      set((s) => ({ tabs: [...s.tabs, tab], ...(activate ? { activeKey: path } : {}) }));
      await loadTabContent(path);
    },

    openPluginEditor: (requestedPath, pluginId, editorId) => {
      const path = resolveWorkspacePath(requestedPath);
      const again = () => actions.openPluginEditor(path, pluginId, editorId);
      const binding = { pluginId, editorId };
      if (guardPluginRebind(get(), path, binding, again) || guardPluginSwitch(get(), path, again)) {
        return;
      }
      set((s) => ({
        tabs: applyOpenPluginEditor(s.tabs, path, pluginId, editorId),
        activeKey: path,
      }));
    },

    bindPluginEditorInstance: (path, instanceId) =>
      set((s) => ({ tabs: bindPluginInstance(s.tabs, path, instanceId) })),

    openWithBuiltinEditor: async (path) => {
      const again = () => void actions.openWithBuiltinEditor(path);
      if (guardPluginClose(get(), path, again) || guardPluginSwitch(get(), path, again)) return;
      set((s) => ({ tabs: unbindPluginEditor(s.tabs, path), activeKey: path }));
      await loadTabContent(path);
    },

    openHome: () => {
      // 单例：已存在仅激活；否则追加一个主页标签并激活。
      if (get().tabs.some((t) => t.id === HOME_TAB_ID)) {
        get().setActive(HOME_TAB_ID);
        return;
      }
      set((s) => ({ tabs: [...s.tabs, newHomeTab()], activeKey: HOME_TAB_ID }));
    },

    closeTab: (id) => {
      if (guardPluginClose(get(), id, () => get().closeTab(id))) return;
      const closing = get().tabs.find((t) => t.id === id);
      if (closing && isBrowserTab(closing)) void closeBrowserWebview(closing);
      // Office 草稿跟标签走：关闭后再打开以磁盘为准。未保存确认在调用方（`closeEditorTabsGuarded`）。
      if (closing && isFileTab(closing)) clearOfficeDraft(closing.path);
      set((s) => {
        const next = removeTabById(s.tabs, s.activeKey, id);
        // 不动 errorsByPath：错误标记与 model 生命周期解耦，关标签后文件树仍保留红标。
        if (!next) return s;
        if (!closing || !isFileTab(closing)) return next;
        const documentContentByPath = { ...s.documentContentByPath };
        delete documentContentByPath[closing.path];
        return { ...next, documentContentByPath };
      });
    },

    closeTabs: (ids) => {
      for (const id of ids) get().closeTab(id);
    },

    togglePinTab: (id) =>
      set((s) => {
        const target = s.tabs.find((tab) => tab.id === id);
        if (!target) return {};
        const toggled = s.tabs.map((tab) =>
          tab.id === id ? { ...tab, pinned: !tab.pinned } : tab,
        );
        // 取消固定：挪到剩余固定标签之后，而不是留在原位插在固定区中间。
        const without = toggled.filter((tab) => tab.id !== id);
        const lastPinned = without.reduce((last, tab, index) => (tab.pinned ? index : last), -1);
        const moved = toggled.find((tab) => tab.id === id)!;
        without.splice(lastPinned + 1, 0, moved);
        return { tabs: pinnedFirst(without) };
      }),

    reorderTab: (draggedId, targetId, placement) =>
      set((s) => ({
        tabs: pinnedFirst(reorderById(s.tabs, draggedId, targetId, placement)),
      })),

    setActive: (id) => {
      if (guardPluginSwitch(get(), id, () => get().setActive(id))) return;
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === id && isBrowserTab(t) ? { ...t, lastAccessed: Date.now() } : t,
        ),
        activeKey: id,
      }));
    },

    setContent: (path, content) => {
      set((s) => {
        const current = s.tabs.find((tab) => isFileTab(tab) && tab.path === path);
        if (!current || !isFileTab(current)) return s;
        const dirty = isDirtyContent(content, current.original);
        return {
          documentContentByPath: { ...s.documentContentByPath, [path]: content },
          tabs:
            current.dirty === dirty
              ? s.tabs
              : s.tabs.map((tab) =>
                  isFileTab(tab) && tab.path === path ? { ...tab, dirty } : tab,
                ),
        };
      });
    },

    save: async (path) => {
      const tab = get().tabs.find((t) => isFileTab(t) && t.path === path);
      // 未加载的恢复标签内容是空串，保存会把磁盘文件清空。
      if (!tab || !isFileTab(tab)) return;
      if (forwardPluginEditorSave(tab)) return;
      if (tab.readOnly || tab.deferred !== null) return;
      const content = get().documentContentByPath[path] ?? tab.content;
      set((s) => ({
        tabs: s.tabs.map((t) => (isFileTab(t) && t.path === path ? { ...t, saving: true } : t)),
      }));
      try {
        await invokeCmd(CMD.FS_WRITE_TEXT, { path, content });
        set((s) => ({
          tabs: s.tabs.map((t) =>
            isFileTab(t) && t.path === path
              ? { ...t, saving: false, content, original: content, dirty: false, error: null }
              : t,
          ),
          documentContentByPath: { ...s.documentContentByPath, [path]: content },
        }));
        // 落盘后：刷新 git 徽标，引用了这个文件的浏览器预览 / 内嵌预览跟着刷新。
        afterFileSaved(path);
      } catch (e) {
        logger.error(`保存失败 (${path}): ${errMsg(e)}`);
        set((s) => ({
          tabs: s.tabs.map((t) =>
            isFileTab(t) && t.path === path ? { ...t, saving: false, error: errMsg(e) } : t,
          ),
        }));
      }
    },

    revert: (path) => {
      set((s) => {
        const current = s.tabs.find((tab) => isFileTab(tab) && tab.path === path);
        const original =
          current && isFileTab(current) ? current.original : (s.documentContentByPath[path] ?? "");
        return {
          tabs: s.tabs.map((t) =>
            isFileTab(t) && t.path === path ? { ...t, content: original, dirty: false } : t,
          ),
          documentContentByPath: {
            ...s.documentContentByPath,
            [path]: original,
          },
        };
      });
    },

    revealRange: (path, startLine, endLine, options) => {
      void get().openFile(path, options);
      set({ revealRequest: { path, startLine, endLine, nonce: Date.now() } });
    },
  };
  return actions;
}
