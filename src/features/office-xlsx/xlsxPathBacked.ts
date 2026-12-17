/**
 * Canvas 开关开着时，xlsx 标签走 Canvas 会话（worker 按路径打开），标签加载 / 重载只 stat，
 * 不把整份文件读成 data URL，也不受 data URL 的大小上限（大表正是 Canvas 要接的）。
 * 开关关着、或这个标签已切回旧编辑器（xlsxLegacyTabs.ts）时，旧编辑器还要 data URL，照旧读。
 * 磁盘被别处改动由 Canvas 自己的底稿指纹处理。磁盘重载同口径，见 stores/editorFileReloadBinary.ts。
 */
import { extOf } from "../../components/editor/fileKind";
import { XLSX_EXT } from "./constants";
import { isXlsxCanvasEnabled } from "./xlsxCanvasDevSwitch";
import { isXlsxLegacyTab } from "./xlsxLegacyTabs";

export function isXlsxPathBacked(path: string, enabled: boolean = isXlsxCanvasEnabled()): boolean {
  return enabled && extOf(path) === XLSX_EXT && !isXlsxLegacyTab(path);
}
