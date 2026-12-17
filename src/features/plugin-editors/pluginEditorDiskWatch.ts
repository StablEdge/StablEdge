/**
 * 插件编辑器标签的「外部修改 → 通知插件重新加载」（方案 §3.4 E4）。
 *
 * 宿主不持有插件正文，不能像内置标签那样重读后替换内容；做法是比对磁盘指纹（大小 + 修改时间），
 * 变了就递增该路径的重载序号，`PluginEditorBody` 依赖它关掉旧会话、重开新会话，插件经
 * `editor.read_document` 拿到新文档。有未保存修改的标签不重载（不冲掉用户的修改），
 * 之后保存会被宿主的 mtime / sha256 校验拒绝（WRITE_CONFLICT）。
 *
 * 保活中隐藏的实例仍在比对范围内（指纹随会话保留），但不当场重开：记为待重载，
 * 等标签再次显示时（`flushDeferredPluginReload`）再递增序号，免得用户看不到的实例反复重建。
 */
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isFileTab, type EditorTab } from "../../stores/editorTabs";
import { isPluginEditorHidden } from "./pluginEditorKeepAlive";

interface DiskStamp {
  size: number;
  modifiedMs: number | null;
}

interface PluginEditorReloadState {
  nonceByPath: Record<string, number>;
}

export const usePluginEditorReloadStore = create<PluginEditorReloadState>(() => ({
  nonceByPath: {},
}));

const stamps = new Map<string, DiskStamp>();
/** 磁盘已变、但标签正隐藏而推迟重载的路径。 */
const deferred = new Set<string>();

function bumpReload(path: string): void {
  usePluginEditorReloadStore.setState((s) => ({
    nonceByPath: { ...s.nonceByPath, [path]: (s.nonceByPath[path] ?? 0) + 1 },
  }));
}

async function statOf(path: string): Promise<DiskStamp> {
  const meta = await invokeCmd(CMD.FS_STAT, { path });
  return { size: meta.size, modifiedMs: meta.modified_ms ?? null };
}

function sameStamp(a: DiskStamp, b: DiskStamp): boolean {
  return a.size === b.size && a.modifiedMs === b.modifiedMs;
}

/** 会话打开 / 本标签写回成功后记下磁盘指纹，之后的比对以它为准。 */
export async function recordPluginDocumentStamp(path: string): Promise<void> {
  try {
    stamps.set(path, await statOf(path));
  } catch (error) {
    stamps.delete(path);
    logger.warn("[plugin-editor] 读取文件指纹失败", error);
  }
}

export function forgetPluginDocumentStamp(path: string): void {
  stamps.delete(path);
  deferred.delete(path);
}

/**
 * 标签重新显示：隐藏期间磁盘变过就此刻通知重载。期间已有未保存修改的不重载（与
 * `reloadChangedPluginEditors` 同一规则，之后保存由宿主冲突校验拦下）。
 */
export function flushDeferredPluginReload(path: string, dirty: boolean): void {
  if (!deferred.delete(path) || dirty) return;
  bumpReload(path);
}

/**
 * 磁盘重载时调用：对没有未保存修改、有会话（已有指纹）的插件标签比对指纹，变了就通知重载；
 * 隐藏的先记下，切回来再重载。
 * 失败只记日志，绝不影响内置标签的重载。
 */
export async function reloadChangedPluginEditors(tabs: readonly EditorTab[]): Promise<void> {
  const idle = tabs.filter(
    (tab) => isFileTab(tab) && tab.pluginEditor && !tab.dirty && stamps.has(tab.path),
  );
  await Promise.all(
    idle.map(async (tab) => {
      if (!isFileTab(tab)) return;
      const before = stamps.get(tab.path);
      try {
        const now = await statOf(tab.path);
        if (!before || sameStamp(before, now)) return;
        stamps.set(tab.path, now);
        if (isPluginEditorHidden(tab.id)) deferred.add(tab.path);
        else bumpReload(tab.path);
      } catch (error) {
        logger.warn("[plugin-editor] 比对文件指纹失败", error);
      }
    }),
  );
}
