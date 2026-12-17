/**
 * 文件标签的磁盘重载动作（从 `editorFileActions` 拆出，控制单文件体量）。
 *
 * 每次整文件读入前都先 `FS_STAT` 判断大小：标签打开后文件可能继续增长（日志类文件），
 * 超过上限的标签只标成 `oversized` 占位，不再整文件读入，避免 IPC 带出 GB 级数据把
 * WebView2 撑到 OOM。文件缩回上限内时自动恢复正常加载。
 *
 * 启动恢复出的 `deferred` 标签还没读过内容：批量重载跳过它们（不然懒加载形同虚设），
 * 用户显式「从磁盘重载」则等同首次加载。
 *
 * 自动重载（非 force）先 stat：修改时间与大小都没变就不重读。还在加载中的标签不并发重读，
 * 登记为「读完后再核对」（见 `editorLoadRecheck`）。
 *
 * 超限占位和二进制标签的重读在 `editorFileReloadBinary`（Excel Canvas 按路径的 xlsx 只 stat，不读 data URL）。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import {
  classifyFileKind,
  isTooLargeToEdit,
  type EditorFileKind,
} from "../components/editor/fileKind";
import { errMsg, isMissingDiskFileError } from "./editorPersistence";
import { isFileTab, type EditorTab, type FileEditorTab } from "./editorTabs";
import { reloadChangedPluginEditors } from "../features/plugin-editors/pluginEditorDiskWatch";
import { requestRecheckAfterLoad } from "./editorLoadRecheck";
import { diskPathMatcher } from "../features/editor/disk-sync/diskPathKey";
import { createBinaryReload, statsWhileDirty } from "./editorFileReloadBinary";

/** 重载动作子集（并入 `FileActions`）。 */
export interface ReloadActions {
  reloadFromDisk: (path: string) => Promise<void>;
  /**
   * 所有空闲、未修改的标签按 stat 核对，变了才重读；返回重载的标签数。
   * 给了 `paths` 时只核对路径（或其上级目录）在列表里的标签；省略 / null = 全量。
   */
  reloadOpenFromDisk: (paths?: readonly string[] | null) => Promise<number>;
  /**
   * 单个标签按 stat 核对：未修改且磁盘变了才重读，返回是否重读。dirty / 保存中 / 未加载的
   * 标签不动（按路径的 xlsx 例外：dirty 也 stat，见 `statsWhileDirty`）；加载中的标签登记为读完后再核对。
   */
  syncFromDisk: (path: string) => Promise<boolean>;
}

/** 文件动作切片实际读写的宿主 store 字段（避免反向 import `EditorState` 造成循环依赖）。 */
export interface FileActionsStore {
  tabs: EditorTab[];
  documentContentByPath: Record<string, string>;
  activeKey: string | null;
  revealRequest: { path: string; startLine: number; endLine: number; nonce: number } | null;
  /** 本次启动因上次恢复中途退出而进入安全模式（只在内存，供提示条展示）。 */
  restoreSafeMode: boolean;
  openFile: (path: string, options?: { activate?: boolean }) => Promise<void>;
  ensureLoaded: (path: string) => Promise<void>;
  syncFromDisk: (path: string) => Promise<boolean>;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
}
export type FileActionsSet = (
  updater: Partial<FileActionsStore> | ((s: FileActionsStore) => Partial<FileActionsStore>),
) => void;
export type FileActionsGet = () => FileActionsStore;

/** 以 data URL 整体渲染的标签类型（图片 / PDF / Office）。 */
export function isBinaryPreviewKind(kind: EditorFileKind): boolean {
  return kind === "image" || kind === "pdf" || kind === "office";
}

/** 构造重载动作，复用宿主 store 的 set/get。 */
export function createReloadActions(set: FileActionsSet, get: FileActionsGet): ReloadActions {
  const patchTab = (path: string, p: Partial<FileEditorTab>) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (isFileTab(t) && t.path === path ? { ...t, ...p } : t)),
    }));

  // 超限占位和二进制标签（含按路径的 xlsx 只 stat）在 editorFileReloadBinary
  const { markIfOversized, reloadBinary } = createBinaryReload(set);

  const reloadText = async (tab: FileEditorTab, force: boolean): Promise<boolean> => {
    const { path } = tab;
    const meta = await invokeCmd(CMD.FS_STAT, { path });
    const modifiedMs = meta.modified_ms ?? null;
    if (markIfOversized(path, "text", meta.size, force)) return false;
    // 与二进制标签同一口径：大小与修改时间都没变才跳过；平台不给修改时间时只能比大小。
    const unchanged =
      !tab.oversized &&
      meta.size === tab.byteSize &&
      (modifiedMs === null || modifiedMs === tab.modifiedMs);
    if (!force && unchanged) return false;
    const content = await invokeCmd(CMD.FS_READ_TEXT, { path });
    let applied = false;
    set((s) => {
      const current = s.tabs.find((candidate) => isFileTab(candidate) && candidate.path === path);
      // 自动重载窗口内用户可能又改了；仍 dirty 则不覆盖。显式重载（force）丢弃修改。
      if (!current || !isFileTab(current) || (!force && current.dirty)) return {};
      applied = true;
      return {
        tabs: s.tabs.map((t) =>
          isFileTab(t) && t.path === path
            ? {
                ...t,
                content,
                original: content,
                dirty: false,
                byteSize: meta.size,
                modifiedMs,
                readOnly: isTooLargeToEdit(meta.size),
                oversized: false,
                error: null,
              }
            : t,
        ),
        documentContentByPath: { ...s.documentContentByPath, [path]: content },
      };
    });
    return applied;
  };

  /** 空闲标签按类型自动重载（非 force），返回是否重读。 */
  const syncIdleTab = (tab: FileEditorTab): Promise<boolean> => {
    const kind = classifyFileKind(tab.path);
    if (isBinaryPreviewKind(kind)) return reloadBinary(tab, kind, false);
    if (kind === "text") return reloadText(tab, false);
    return Promise.resolve(false);
  };

  return {
    reloadFromDisk: async (path) => {
      const tab = get().tabs.find((t) => isFileTab(t) && t.path === path);
      // 插件编辑器标签的正文在插件里，宿主重读只会覆盖空串。
      if (!tab || !isFileTab(tab) || tab.pluginEditor) return;
      // 还没读过内容的恢复标签：显式重载就是首次加载，走与打开文件相同的分级读取。
      if (tab.deferred !== null) {
        await get().ensureLoaded(path);
        return;
      }
      // 文件分类表可能在热更新或版本升级后变化；按当前路径重新判定，避免旧标签继续
      // 把新识别出的二进制格式（如 .npy）交给 FS_READ_TEXT。
      const currentKind = classifyFileKind(tab.path);
      if (currentKind === "unsupported") {
        if (tab.fileKind !== currentKind || tab.error) {
          patchTab(path, { fileKind: currentKind, loading: false, error: null });
        }
        return;
      }
      try {
        if (isBinaryPreviewKind(currentKind)) {
          await reloadBinary(tab, currentKind, true);
          return;
        }
        if (currentKind !== "text") return;
        await reloadText(tab, true);
      } catch (e) {
        if (isMissingDiskFileError(e)) {
          get().closeTab(path);
          return;
        }
        logger.error(`重载失败 (${path}): ${errMsg(e)}`);
      }
    },

    syncFromDisk: async (path) => {
      const tab = get().tabs.find((t) => isFileTab(t) && t.path === path);
      if (!tab || !isFileTab(tab) || tab.pluginEditor || tab.deferred !== null) return false;
      if (tab.loading) {
        requestRecheckAfterLoad(path);
        return false;
      }
      if ((tab.dirty && !statsWhileDirty(tab)) || tab.saving) return false;
      try {
        return await syncIdleTab(tab);
      } catch (e) {
        if (isMissingDiskFileError(e)) get().closeTab(path);
        else logger.error(`重载失败 (${path}): ${errMsg(e)}`);
        return false;
      }
    },

    reloadOpenFromDisk: async (paths) => {
      // 定向核对：只看改动路径命中的标签，几十个标签时不必每批都逐个 stat。
      const hit = diskPathMatcher(paths);
      const tabs = hit ? get().tabs.filter((t) => isFileTab(t) && hit(t.path)) : get().tabs;
      // 加载中的标签可能读到了半截内容：记下，读完后再核对一次。
      for (const tab of tabs) {
        if (isFileTab(tab) && tab.loading && tab.deferred === null) {
          requestRecheckAfterLoad(tab.path);
        }
      }
      // deferred 标签没有内容可同步，读了反而把懒加载 / 安全模式绕过去。
      const idle = tabs.filter(
        (t): t is FileEditorTab =>
          isFileTab(t) &&
          !t.pluginEditor &&
          t.deferred === null &&
          (!t.dirty || statsWhileDirty(t)) &&
          !t.saving &&
          !t.loading,
      );
      const reclassified = new Map(
        idle
          .map((tab) => [tab, classifyFileKind(tab.path)] as const)
          .filter(([tab, kind]) => tab.fileKind !== kind)
          .map(([tab, kind]) => [tab.path, kind] as const),
      );
      if (reclassified.size > 0) {
        set((s) => ({
          tabs: s.tabs.map((tab) => {
            if (!isFileTab(tab)) return tab;
            const fileKind = reclassified.get(tab.path);
            return fileKind ? { ...tab, fileKind, error: null } : tab;
          }),
        }));
      }
      const missing: string[] = [];
      const guarded = async (tab: FileEditorTab): Promise<boolean> => {
        try {
          return await syncIdleTab(tab);
        } catch (e) {
          if (isMissingDiskFileError(e)) {
            missing.push(tab.path);
            return false;
          }
          logger.error(`重载失败 (${tab.path}): ${errMsg(e)}`);
          return false;
        }
      };
      // 插件标签不读正文，只比对指纹并通知插件重新加载（方案 §3.4 E4）。
      const plugins = reloadChangedPluginEditors(tabs);
      const reloaded = await Promise.all(idle.map(guarded));
      await plugins;
      // 并行关标签会互相覆盖 tabs；读完再串行关掉已经不存在的路径。
      for (const path of missing) {
        get().closeTab(path);
      }
      return reloaded.filter(Boolean).length;
    },
  };
}
