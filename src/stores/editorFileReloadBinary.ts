/**
 * 磁盘重载里按大小分级和二进制标签的部分（从 `editorFileReload` 拆出，控制单文件体量）。
 *
 * - `markIfOversized`：超过上限的标签标成 `oversized` 占位并丢掉已读内容，不再整文件读入。
 * - `reloadBinary`：图片 / PDF / Office 标签按 stat 核对，变了才整份重读成 data URL。
 * - Excel Canvas 按路径打开的 xlsx 标签（`isXlsxPathBacked`）：只 stat 更新大小和修改时间，
 *   不读 data URL，也不按 data URL 的上限标超大（和 `editorFileLoad` 同口径）。未保存标记归 Canvas 的编辑控制器管，这里不动。
 *   有未保存改动时也 stat（`statsWhileDirty`）：Canvas 盯标签上这两个值发现磁盘被别处改了，
 *   没草稿就原地重开、有草稿先问（office-xlsx/useXlsxDiskChange）。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { isTooLargeToOpen, type EditorFileKind } from "../components/editor/fileKind";
import { isFileTab, type EditorTab, type FileEditorTab } from "./editorTabs";
import { isXlsxPathBacked } from "../features/office-xlsx/xlsxPathBacked";

/** 有未保存改动也要参加自动核对的标签：按路径的 xlsx 只 stat、不碰内容和未保存标记。 */
export function statsWhileDirty(tab: FileEditorTab): boolean {
  return isXlsxPathBacked(tab.path);
}

/** 本模块读写的宿主 store 字段。 */
interface BinaryReloadSlice {
  tabs: EditorTab[];
  documentContentByPath: Record<string, string>;
}
export type BinaryReloadSet = (
  updater: (s: BinaryReloadSlice) => Partial<BinaryReloadSlice>,
) => void;

export interface BinaryReload {
  /**
   * 超过上限：标成占位并丢掉已读内容。返回 true 表示调用方应跳过读取。
   * `force`（用户显式「从磁盘重载」）时连未保存的修改一起丢弃。
   */
  markIfOversized: (
    path: string,
    kind: EditorFileKind,
    byteSize: number,
    force: boolean,
  ) => boolean;
  /** 二进制标签按需重读，返回是否重读（按路径的 xlsx：元数据是否变了）。 */
  reloadBinary: (tab: FileEditorTab, kind: EditorFileKind, force: boolean) => Promise<boolean>;
}

export function createBinaryReload(set: BinaryReloadSet): BinaryReload {
  const markIfOversized: BinaryReload["markIfOversized"] = (path, kind, byteSize, force) => {
    if (!isTooLargeToOpen(kind, byteSize)) return false;
    set((s) => ({
      tabs: s.tabs.map((t) =>
        isFileTab(t) && t.path === path && (force || !t.dirty)
          ? {
              ...t,
              fileKind: kind,
              oversized: true,
              readOnly: true,
              byteSize,
              content: "",
              original: "",
              dataUrl: null,
              dirty: false,
              error: null,
            }
          : t,
      ),
      documentContentByPath: { ...s.documentContentByPath, [path]: "" },
    }));
    return true;
  };

  /**
   * 大小与修改时间都没变就跳过——agent 写盘期间刷新最快每 500ms 一次，每次都整份重读
   * PPT / 图片并转 base64 代价太高。拿不到修改时间时只能比较大小。
   */
  const reloadBinary: BinaryReload["reloadBinary"] = async (tab, kind, force) => {
    const meta = await invokeCmd(CMD.FS_STAT, { path: tab.path });
    const modifiedMs = meta.modified_ms ?? null;
    const unchanged =
      meta.size === tab.byteSize && (modifiedMs === null || modifiedMs === tab.modifiedMs);
    if (isXlsxPathBacked(tab.path)) {
      if (unchanged && !tab.oversized) return false;
      set((s) => ({
        tabs: s.tabs.map((t) =>
          isFileTab(t) && t.path === tab.path
            ? {
                ...t,
                fileKind: kind,
                byteSize: meta.size,
                modifiedMs,
                oversized: false,
                error: null,
              }
            : t,
        ),
      }));
      return true;
    }
    if (markIfOversized(tab.path, kind, meta.size, force)) return false;
    if (!force && unchanged && tab.dataUrl) return false;
    const dataUrl = await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path: tab.path });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        // 读盘期间用户可能开始编辑（Office 标签会置 dirty），此时不覆盖。
        isFileTab(t) && t.path === tab.path && (force || !t.dirty)
          ? {
              ...t,
              fileKind: kind,
              dataUrl,
              byteSize: meta.size,
              modifiedMs,
              oversized: false,
              dirty: false,
              error: null,
            }
          : t,
      ),
    }));
    return true;
  };

  return { markIfOversized, reloadBinary };
}
