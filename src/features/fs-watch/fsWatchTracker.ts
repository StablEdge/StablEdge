/**
 * 项目文件监听的前端一侧（0.4.5 任务 34-4）。
 *
 * 文件树每挂着一个根（单项目根 / 联调组成员根）就登记一次；登记集合变化时把整组根交给宿主
 * `fs_watch_track_roots`，切走工作区时旧根随组件卸载而注销，宿主即停掉对应监听（暂停）。
 * 切回来漏掉的变化由 34-3 的后台校准补上，这里不额外处理。
 *
 * 宿主推来的 `fs_watch_changed` 按路径分发给包含它的根：只让受影响目录重读、已删路径丢缓存。
 * 批次溢出或监听停止时目录列表不可信，改走现有的整树刷新（`bumpFileTree`）。
 * 已打开的编辑器 / 预览按 `changed_files` 定向核对；文件列表不完整或监听停止时全量核对。
 *
 * 开关关闭、没有激活项目（全局模式）时不订阅事件、不调宿主命令，文件树行为与 34-3 完全一致。
 */
import type { FsWatchChangedPayload } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useGitStore } from "../../stores/gitStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { FS_WATCH_PREF_OFF, PREF_KEY_FS_WATCH_ENABLED } from "./constants";
import { DISK_SYNC_SOURCE, notifyDiskChanged } from "../editor/disk-sync/diskSync";

/** 落在某个根下的一批变化。 */
export interface TreeRootChange {
  /** 需要重读直接子项的目录。 */
  dirs: string[];
  /** 已不存在的路径（删除 / 改名的旧名）。 */
  removed: string[];
}

export type TreeRootListener = (change: TreeRootChange) => void;

const roots = new Map<string, Set<TreeRootListener>>();
let lastSent: string[] = [];
let syncScheduled = false;
let unlistenPromise: Promise<UnlistenFn | null> | null = null;
let storeUnsubs: Array<() => void> = [];

export function isFsWatchEnabled(): boolean {
  return useUiPreferences.getState().values[PREF_KEY_FS_WATCH_ENABLED] !== FS_WATCH_PREF_OFF;
}

function isSameOrInside(path: string, root: string): boolean {
  if (path === root) return true;
  const base = root.replace(/[\\/]+$/, "");
  if (!path.startsWith(base)) return false;
  const next = path.charAt(base.length);
  return next === "/" || next === "\\";
}

function desiredRoots(): string[] {
  const hasProject = useWorkspaceStore.getState().state?.active_workspace != null;
  if (!hasProject || !isFsWatchEnabled()) return [];
  return [...roots.keys()].sort();
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((root, index) => root === b[index]);
}

/** 本批无需通知磁盘同步的标记（与 `null` = 全量核对区分）。 */
const NO_DISK_SYNC = undefined;

/**
 * 本批要交给磁盘同步的路径：`null` 全量核对，数组按路径定向核对，`undefined` 不通知。
 * `changed_files_overflow` 与目录列表的 `overflow` 相互独立：目录溢出时文件列表仍可能完整。
 */
function diskSyncPaths(payload: FsWatchChangedPayload): readonly string[] | null | undefined {
  if (payload.changed_files_overflow || payload.stopped) return null;
  if (payload.changed_files.length > 0) return payload.changed_files;
  // 旧宿主 / 只有目录变化的批：文件列表帮不上，沿用全量核对。
  if (payload.overflow || payload.dirs.length > 0 || payload.removed.length > 0) return null;
  return NO_DISK_SYNC;
}

function notifyDiskSync(payload: FsWatchChangedPayload): void {
  const paths = diskSyncPaths(payload);
  if (paths === NO_DISK_SYNC) return;
  void notifyDiskChanged(paths, DISK_SYNC_SOURCE.FS_WATCH);
}

/** 宿主推来的一批变化：按根分发；溢出 / 停止时整树刷新。导出供单测直接驱动。 */
export function dispatchFsWatchChange(payload: FsWatchChangedPayload): void {
  // 已打开的编辑器标签与预览：先于下面的提前返回处理，溢出批也不能漏掉。
  notifyDiskSync(payload);
  if (payload.overflow || payload.stopped) {
    if (payload.stopped) logger.warn(`[fs-watch] 宿主停止监听，回到原有刷新方式: ${payload.root}`);
    useWorkspaceStore.getState().bumpFileTree();
    return;
  }
  for (const [root, listeners] of roots) {
    const change: TreeRootChange = {
      dirs: payload.dirs.filter((dir) => isSameOrInside(dir, root)),
      removed: payload.removed.filter((path) => isSameOrInside(path, root)),
    };
    if (change.dirs.length === 0 && change.removed.length === 0) continue;
    for (const listener of [...listeners]) listener(change);
  }
  // git 状态：gitStore 自带在途合并与最小间隔，连发的批次不会打满 git 子进程。
  // 只有 changed_files 的批（规则忽略目录里的内容修改）dirs / removed 为空、tracked_changed 为假，
  // 上面的分发与这里都会自然跳过，不会触发文件树重读或 git 刷新。
  if (payload.tracked_changed) void useGitStore.getState().refresh(payload.root);
}

function setListening(on: boolean): void {
  if (on && !unlistenPromise) {
    unlistenPromise = listenHostEvent(EVENT.HOST.FS_WATCH_CHANGED, (event) => {
      dispatchFsWatchChange(event.payload);
    }).catch((error: unknown) => {
      logger.warn("[fs-watch] 订阅 fs_watch_changed 失败，沿用原有刷新方式:", error);
      return null;
    });
  } else if (!on && unlistenPromise) {
    const pending = unlistenPromise;
    unlistenPromise = null;
    void pending.then((unlisten) => unlisten?.());
  }
}

async function sync(): Promise<void> {
  const next = desiredRoots();
  setListening(next.length > 0);
  if (sameRoots(next, lastSent)) return;
  lastSent = next;
  try {
    await invokeCmd(CMD.FS_WATCH_TRACK_ROOTS, { roots: next });
  } catch (error: unknown) {
    // 宿主不可用或报错：不影响文件树，照原方式刷新。
    logger.warn("[fs-watch] 登记监听根失败:", error);
  }
}

function scheduleSync(): void {
  if (syncScheduled) return;
  syncScheduled = true;
  // 同一轮渲染里的注销 + 登记（切工作区、StrictMode 双挂载）合并成一次宿主调用。
  queueMicrotask(() => {
    syncScheduled = false;
    void sync();
  });
}

function watchStores(on: boolean): void {
  if (on && storeUnsubs.length === 0) {
    storeUnsubs = [
      useUiPreferences.subscribe(scheduleSync),
      useWorkspaceStore.subscribe(scheduleSync),
    ];
  } else if (!on) {
    for (const unsub of storeUnsubs) unsub();
    storeUnsubs = [];
  }
}

/**
 * 文件树登记一个根并接收落在其下的变化；返回注销函数（组件卸载 / 根变化时调用）。
 * 同一根可被多处登记，最后一处注销才停止监听。
 */
export function watchTreeRoot(root: string, listener: TreeRootListener): () => void {
  let listeners = roots.get(root);
  if (!listeners) {
    listeners = new Set();
    roots.set(root, listeners);
  }
  listeners.add(listener);
  watchStores(true);
  scheduleSync();
  return () => {
    const current = roots.get(root);
    current?.delete(listener);
    if (current && current.size === 0) roots.delete(root);
    if (roots.size === 0) watchStores(false);
    scheduleSync();
  };
}

/** 单测用：清空模块状态。 */
export function resetFsWatchTrackerForTest(): void {
  roots.clear();
  lastSent = [];
  syncScheduled = false;
  setListening(false);
  watchStores(false);
}
