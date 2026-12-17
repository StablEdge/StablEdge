/**
 * 各 Excel 文件的缩放比例只记在本机（用户定版 Q2）：不写进文件，也不进保存的 ChangeSet。
 * 存 `STORAGE_KEY.SE_XLSX_ZOOM_V1`，经 scopedLocalStorage 按账号隔离；最多 XLSX_ZOOM_MEMORY_MAX_ENTRIES 条，
 * 按最近使用淘汰。读到坏数据一律当没存过，不抛错。100% 不单独存（删掉该条）。
 */

import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { XLSX_ZOOM_DEFAULT, XLSX_ZOOM_MEMORY_MAX_ENTRIES } from "./constants";
import { clampZoom } from "./zoomSteps";

type ZoomEntry = { zoom: number; usedAt: number };
type ZoomMap = Record<string, ZoomEntry>;

function isEntry(value: unknown): value is ZoomEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.zoom === "number" &&
    Number.isFinite(entry.zoom) &&
    typeof entry.usedAt === "number"
  );
}

function readMap(): ZoomMap {
  const raw = scopedLocalStorage.getItem(STORAGE_KEY.SE_XLSX_ZOOM_V1);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: ZoomMap = {};
    for (const [path, entry] of Object.entries(parsed)) {
      if (isEntry(entry)) out[path] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: ZoomMap): void {
  const entries = Object.entries(map)
    .sort((a, b) => b[1].usedAt - a[1].usedAt)
    .slice(0, XLSX_ZOOM_MEMORY_MAX_ENTRIES);
  try {
    if (entries.length === 0) scopedLocalStorage.removeItem(STORAGE_KEY.SE_XLSX_ZOOM_V1);
    else
      scopedLocalStorage.setItem(
        STORAGE_KEY.SE_XLSX_ZOOM_V1,
        JSON.stringify(Object.fromEntries(entries)),
      );
  } catch {
    // 配额满等写失败：缩放只是偏好，丢了不影响编辑。
  }
}

/** 这个文件上次的缩放比例；没记过返回 100%。 */
export function loadZoom(path: string): number {
  const entry = readMap()[path];
  return entry ? clampZoom(entry.zoom) : XLSX_ZOOM_DEFAULT;
}

/** 记下这个文件的缩放比例；回到 100% 时删掉该条。now 只给测试用。 */
export function saveZoom(path: string, zoom: number, now: number = Date.now()): void {
  const map = readMap();
  const value = clampZoom(zoom);
  if (value === XLSX_ZOOM_DEFAULT) delete map[path];
  else map[path] = { zoom: value, usedAt: now };
  writeMap(map);
}
