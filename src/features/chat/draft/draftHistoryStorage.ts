import { STORAGE_KEY } from "../../../platform/storage";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import {
  chipHintsFromUnknown,
  compactChipHints,
  type ChipHints,
} from "../../../components/Chat/chatInput/chipHints";
import {
  COMPOSER_DRAFT_MAX_CHARS,
  COMPOSER_DRAFT_MAX_ENTRIES,
  DRAFT_HISTORY_PER_THREAD,
} from "./constants";

/**
 * 最近草稿环（Q-286-11）：输入框一次被拿掉一大段之前的原文，每个对话留最近几版，重启后仍在。
 *
 * 单独一个键而不是塞进草稿条目：草稿在清空 / 发送时整条删除，恰好是需要兜底的时刻。
 * `text` 与草稿同一格式（chip 原文，附件带落盘路径），`hints` 同草稿。生命周期跟着草稿走：
 * 删对话时一起删、新对话草稿变成真实对话时一起挪（见 `composerDraftStorage`）。
 */
export interface DraftVersion {
  text: string;
  hints?: ChipHints;
  savedAt: number;
}

type HistoryMap = Record<string, DraftVersion[]>;

function isVersion(value: unknown): value is DraftVersion {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.text === "string" && typeof entry.savedAt === "number";
}

function readAll(): HistoryMap {
  try {
    const raw = scopedLocalStorage.getItem(STORAGE_KEY.SE_COMPOSER_DRAFT_HISTORY_V1);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: HistoryMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const versions = value.filter(isVersion).slice(0, DRAFT_HISTORY_PER_THREAD);
      if (versions.length > 0) result[key] = versions;
    }
    return result;
  } catch {
    return {};
  }
}

function writeAll(map: HistoryMap): void {
  try {
    if (Object.keys(map).length === 0) {
      scopedLocalStorage.removeItem(STORAGE_KEY.SE_COMPOSER_DRAFT_HISTORY_V1);
      return;
    }
    scopedLocalStorage.setItem(STORAGE_KEY.SE_COMPOSER_DRAFT_HISTORY_V1, JSON.stringify(map));
  } catch {
    // 配额满或存储不可用：只是少了这层兜底，提示条上的「恢复」仍用内存里那一版。
  }
}

/** 这个对话的各版，新的在前。 */
export function listDraftVersions(key: string): DraftVersion[] {
  return (readAll()[key] ?? []).map((version) => {
    const hints = compactChipHints(chipHintsFromUnknown(version.hints));
    return { text: version.text, savedAt: version.savedAt, ...(hints ? { hints } : {}) };
  });
}

/**
 * 存一版到最前面。空白、超过草稿字符上限、与最新一版原文相同的不存；每对话超出时丢最老的，
 * 全表对话数超出时淘汰最新一版也最老的对话。
 */
export function pushDraftVersion(key: string, version: DraftVersion): void {
  if (!version.text.trim() || version.text.length > COMPOSER_DRAFT_MAX_CHARS) return;
  const map = readAll();
  const versions = map[key] ?? [];
  if (versions[0]?.text === version.text) return;
  const hints = compactChipHints(version.hints);
  const stored: DraftVersion = { text: version.text, savedAt: version.savedAt };
  if (hints) stored.hints = hints;
  map[key] = [stored, ...versions].slice(0, DRAFT_HISTORY_PER_THREAD);
  const keys = Object.keys(map);
  if (keys.length > COMPOSER_DRAFT_MAX_ENTRIES) {
    keys
      .sort((a, b) => map[a][0].savedAt - map[b][0].savedAt)
      .slice(0, keys.length - COMPOSER_DRAFT_MAX_ENTRIES)
      .forEach((stale) => delete map[stale]);
  }
  writeAll(map);
}

/** 对话被删除：各版一起删。 */
export function forgetDraftHistory(key: string): void {
  const map = readAll();
  if (!(key in map)) return;
  delete map[key];
  writeAll(map);
}

/** 草稿挪键时一起挪；目标已有记录时两边合并，按时间取最近几版。 */
export function moveDraftHistory(fromKey: string, toKey: string): void {
  const map = readAll();
  const from = map[fromKey];
  if (!from || fromKey === toKey) return;
  delete map[fromKey];
  map[toKey] = [...from, ...(map[toKey] ?? [])]
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, DRAFT_HISTORY_PER_THREAD);
  writeAll(map);
}
