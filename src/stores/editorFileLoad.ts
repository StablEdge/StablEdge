/**
 * 文件标签的内容加载与启动会话恢复（从 `editorFileActions` 拆出，控制单文件体量）。
 *
 * 启动恢复只建标签不读内容（`deferred`），真正渲染到的标签才经 `ensureLoaded` 读盘：
 * 会话里一个超大或异常文件不会在启动时被批量读入。再叠一层恢复哨兵（见
 * `editorRestoreSentinel`）：上次恢复中途进程退出时，本次所有文件标签都等用户手动加载。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import {
  classifyFileKind,
  isTooLargeToEdit,
  isTooLargeToOpen,
} from "../components/editor/fileKind";
import {
  BROWSER_TAB_STATE,
  EDITOR_TAB_DEFERRED,
  HOME_TAB_ID,
} from "../components/editor/constants";
import {
  errMsg,
  readSessionSnapshot,
  markSessionRestored,
  beginSessionRestore,
} from "./editorPersistence";
import { armRestoreSentinel, scheduleRestoreSentinelClear } from "./editorRestoreSentinel";
import {
  newFileTab,
  newBrowserTab,
  newHomeTab,
  browserTabId,
  isFileTab,
  isBrowserTab,
  isHomeTab,
  type EditorTab,
  type FileEditorTab,
} from "./editorTabs";
import { resolveWorkspacePath } from "./workspacePath";
import {
  isBinaryPreviewKind,
  type FileActionsGet as Get,
  type FileActionsSet as Set,
} from "./editorFileReload";
import { restorePluginEditorTabs } from "../features/plugin-editors/pluginEditorRestore";
import { takeRecheckAfterLoad } from "./editorLoadRecheck";
import { isXlsxPathBacked } from "../features/office-xlsx/xlsxPathBacked";

/** 加载 / 恢复动作子集（并入 `FileActions`）。 */
export interface LoadActions {
  /** 读入 `deferred` 标签的内容（已加载的标签不重复读）；同一路径并发调用共享一次读取。 */
  ensureLoaded: (path: string) => Promise<void>;
  restoreSession: () => Promise<void>;
  /** 关掉安全模式提示条（不影响各标签的手动加载状态）。 */
  dismissRestoreSafeMode: () => void;
}

/** 稳定分区：固定标签整体排在前面，组内保持原顺序。各分屏按全局顺序过滤，因此每栏同样成立。 */
export function pinnedFirst(tabs: EditorTab[]): EditorTab[] {
  if (!tabs.some((tab) => tab.pinned)) return tabs;
  const pinned = tabs.filter((tab) => tab.pinned);
  if (tabs.slice(0, pinned.length).every((tab) => tab.pinned)) return tabs;
  return [...pinned, ...tabs.filter((tab) => !tab.pinned)];
}

/** 构造加载与恢复动作，复用宿主 store 的 set/get。 */
export function createLoadActions(
  set: Set,
  get: Get,
): LoadActions & { loadTabContent: (path: string) => Promise<void> } {
  const inflight = new Map<string, Promise<void>>();

  const patch = (path: string, p: Partial<FileEditorTab>) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (isFileTab(t) && t.path === path ? { ...t, ...p } : t)),
      documentContentByPath:
        typeof p.content === "string"
          ? { ...s.documentContentByPath, [path]: p.content }
          : s.documentContentByPath,
    }));

  /** 按大小分级读取：超限只标占位，不整文件读入；读完（含失败）清掉 `deferred`。 */
  const readTab = async (path: string): Promise<void> => {
    const tab = get().tabs.find((t) => isFileTab(t) && t.path === path);
    if (!tab || !isFileTab(tab)) return;
    const { fileKind } = tab;
    patch(path, { loading: true });
    try {
      const meta = await invokeCmd(CMD.FS_STAT, { path });
      const byteSize = meta.size;
      const modifiedMs = meta.modified_ms ?? null;
      if (isXlsxPathBacked(path)) {
        patch(path, { loading: false, deferred: null, byteSize, modifiedMs });
        return;
      }
      if (isTooLargeToOpen(fileKind, byteSize)) {
        patch(path, {
          loading: false,
          deferred: null,
          oversized: true,
          readOnly: true,
          byteSize,
          modifiedMs,
        });
        return;
      }
      if (isBinaryPreviewKind(fileKind)) {
        const dataUrl = await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path });
        patch(path, { loading: false, deferred: null, dataUrl, byteSize, modifiedMs });
        return;
      }
      if (fileKind === "unsupported") {
        patch(path, { loading: false, deferred: null, byteSize });
        return;
      }
      const content = await invokeCmd(CMD.FS_READ_TEXT, { path });
      patch(path, {
        loading: false,
        deferred: null,
        content,
        original: content,
        dirty: false,
        readOnly: isTooLargeToEdit(byteSize),
        byteSize,
        modifiedMs,
      });
    } catch (e) {
      patch(path, { loading: false, deferred: null, error: errMsg(e) });
    }
  };

  const loadTabContent = (path: string): Promise<void> => {
    const pending = inflight.get(path);
    if (pending) return pending;
    const run = readTab(path).finally(() => inflight.delete(path));
    inflight.set(path, run);
    // 加载期间有写盘通知：可能读到了半截内容，读完后再 stat 核对一次。
    return run.then(async () => {
      if (takeRecheckAfterLoad(path)) await get().syncFromDisk(path);
    });
  };

  return {
    loadTabContent,

    ensureLoaded: async (requestedPath) => {
      const path = resolveWorkspacePath(requestedPath);
      const tab = get().tabs.find((t) => isFileTab(t) && t.path === path);
      if (!tab || !isFileTab(tab) || tab.deferred === null) return;
      await loadTabContent(path);
    },

    dismissRestoreSafeMode: () => set({ restoreSafeMode: false }),

    restoreSession: async () => {
      // 幂等护栏：重复触发（StrictMode 双挂载 / 重挂载）直接返回，避免标签翻倍。
      if (!beginSessionRestore()) return;
      const snapshot = await readSessionSnapshot();
      // 必须在加载任何内容之前写好哨兵；拿不到令牌或读写失败都不阻断恢复。
      const sentinel = await armRestoreSentinel(snapshot.active);
      const deferred = sentinel.safeMode ? EDITOR_TAB_DEFERRED.MANUAL : EDITOR_TAB_DEFERRED.AUTO;
      if (
        snapshot.open.length > 0 &&
        get().tabs.length === 1 &&
        get().tabs.some((t) => isHomeTab(t))
      ) {
        set({ tabs: [], activeKey: null, documentContentByPath: {} });
      }
      let restoredFiles = 0;
      const skipped: string[] = [];
      for (const item of snapshot.open) {
        if (item.kind === "browser") {
          // 去重：同 URL 浏览器标签已存在则跳过——既防重复恢复，也顺带清理历史
          // 快照里已累积的重复项（重启再写回后即收敛为单份）。
          const restoredId = item.uuid ? browserTabId(item.uuid) : null;
          if (
            get().tabs.some((t) => {
              if (!isBrowserTab(t)) return false;
              return restoredId ? t.id === restoredId : t.url === item.url;
            })
          ) {
            continue;
          }
          const tab = newBrowserTab({
            url: item.url,
            title: item.title,
            policy: item.policy,
            keepAlive: item.keepAlive,
            uuid: item.uuid || undefined,
          });
          // 恢复为 cold（页面运行态不可续，切回再加载）；前进/后退历史从快照还原。
          set((s) => ({
            tabs: [
              ...s.tabs,
              {
                ...tab,
                pinned: item.pinned,
                state: BROWSER_TAB_STATE.COLD,
                history: item.history,
                historyIndex: item.historyIndex,
                url: item.history[item.historyIndex] ?? item.url,
              },
            ],
          }));
          continue;
        }
        if (item.kind === "sub_agent") {
          // 旧版本曾把子代理放进编辑工作区；新版本迁入对话标签，
          // 这里直接丢弃旧壳，下一次 session 写回后完成迁移。
          continue;
        }
        // 文件：不支持在编辑器查看的类型跳过（避免恢复时弹"打开所在文件夹"）；
        // 插件候选就绪后若有可用的插件编辑器再补回（见 pluginEditorRestore）。
        if (classifyFileKind(item.path) === "unsupported") {
          skipped.push(resolveWorkspacePath(item.path));
          continue;
        }
        const path = resolveWorkspacePath(item.path);
        const exists = await invokeCmd(CMD.FS_STAT, { path })
          .then(() => true)
          .catch(() => false);
        if (!exists) continue;
        if (get().tabs.some((t) => isFileTab(t) && t.path === path)) continue;
        // 只建标签不读内容：渲染到时由 EditorBody 调 ensureLoaded（安全模式下等用户点）。
        const tab: FileEditorTab = {
          ...newFileTab(path),
          loading: false,
          deferred,
          ...(item.pinned ? { pinned: true } : {}),
        };
        // 与旧版逐个 openFile 的结果一致：快照没记激活项时落在最后恢复的文件上。
        set((s) => ({ tabs: [...s.tabs, tab], activeKey: path }));
        restoredFiles += 1;
      }
      set((s) => ({ tabs: pinnedFirst(s.tabs) }));
      if (snapshot.active && get().tabs.some((t) => t.id === snapshot.active)) {
        get().setActive(snapshot.active);
      } else if (get().tabs.length === 0) {
        set({ tabs: [newHomeTab()], activeKey: HOME_TAB_ID });
      } else if (!get().activeKey || !get().tabs.some((t) => t.id === get().activeKey)) {
        set({ activeKey: get().tabs[0]?.id ?? HOME_TAB_ID });
      }
      if (sentinel.safeMode && restoredFiles > 0) set({ restoreSafeMode: true });
      markSessionRestored(get().tabs, get().activeKey);
      void restorePluginEditorTabs({ get, set }, skipped, snapshot.active ?? null);
      if (sentinel.scopeToken) scheduleRestoreSentinelClear(sentinel.scopeToken);
    },
  };
}
