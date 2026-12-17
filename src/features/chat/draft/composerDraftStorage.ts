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
  NEW_THREAD_DRAFT_KEY,
} from "./constants";
import { dropComposerSnapshot, moveComposerSnapshot } from "./composerDraftStore";
import { forgetDraftHistory, moveDraftHistory } from "./draftHistoryStorage";

/**
 * `hints` 记下草稿里的技能 / 提及 chip：原文里它们只是 `#name` / `@name`，没有 hints
 * 还原时会变成纯文本。引入前存下的条目没有该字段，照旧按纯文本还原。
 * `quotedText` 是输入框上方的引用（Q-286-3 起落盘），旧条目没有该字段。
 */
interface DraftEntry {
  text: string;
  updatedAt: number;
  hints?: ChipHints;
  quotedText?: string;
}

export interface ComposerDraft {
  text: string;
  hints?: ChipHints;
  quotedText?: string;
}

type DraftMap = Record<string, DraftEntry>;

export function composerDraftKey(threadId: string | null | undefined): string {
  return threadId || NEW_THREAD_DRAFT_KEY;
}

function isDraftEntry(value: unknown): value is DraftEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.text === "string" && typeof entry.updatedAt === "number";
}

function readAll(): DraftMap {
  try {
    const raw = scopedLocalStorage.getItem(STORAGE_KEY.SE_COMPOSER_DRAFTS_V1);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: DraftMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isDraftEntry(value)) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeAll(map: DraftMap): void {
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      scopedLocalStorage.removeItem(STORAGE_KEY.SE_COMPOSER_DRAFTS_V1);
      return;
    }
    scopedLocalStorage.setItem(STORAGE_KEY.SE_COMPOSER_DRAFTS_V1, JSON.stringify(map));
  } catch {
    // 配额满或存储不可用：只是失去崩溃兜底，不影响正常输入。
  }
}

export function readComposerDraft(key: string): string {
  return readAll()[key]?.text ?? "";
}

/** 落盘草稿里有没有没发的内容：正文或引用任一非空。 */
export function composerDraftHasContent(key: string): boolean {
  const entry = readAll()[key];
  return Boolean(entry && (entry.text.trim() || (entry.quotedText ?? "").trim()));
}

export function readComposerDraftEntry(key: string): ComposerDraft {
  const entry = readAll()[key];
  if (!entry) return { text: "" };
  const hints = compactChipHints(chipHintsFromUnknown(entry.hints));
  const quotedText = typeof entry.quotedText === "string" ? entry.quotedText : "";
  return {
    text: entry.text,
    ...(hints ? { hints } : {}),
    ...(quotedText ? { quotedText } : {}),
  };
}

/** 对话被删除：落盘草稿、内存副本与最近草稿环一起删掉，不再等条数上限淘汰。 */
export function forgetComposerDraft(key: string): void {
  dropComposerSnapshot(key);
  forgetDraftHistory(key);
  const map = readAll();
  if (!(key in map)) return;
  delete map[key];
  writeAll(map);
}

function sameHints(a: ChipHints | undefined, b: ChipHints | undefined): boolean {
  return (
    JSON.stringify(compactChipHints(a) ?? null) === JSON.stringify(compactChipHints(b) ?? null)
  );
}

/**
 * 把一条草稿整条挪到另一个键下（目标已有草稿时不覆盖，原样保留来源）。草稿变成真实对话、
 * 但输入框里的字并没有发出去时用：新对话的输入框打开时从新键还原。内存里的草稿副本一并挪走，
 * 否则下次打开新对话输入框会从内存里把已经挪走的字还原回来。
 */
export function moveComposerDraft(fromKey: string, toKey: string): void {
  moveComposerSnapshot(fromKey, toKey);
  moveDraftHistory(fromKey, toKey);
  const map = readAll();
  const entry = map[fromKey];
  if (!entry || fromKey === toKey || toKey in map) return;
  delete map[fromKey];
  map[toKey] = entry;
  writeAll(map);
}

/** 写入一条草稿；正文与引用都空白时视为清除。超过条数上限时淘汰最久未改的。 */
export function writeComposerDraft(
  key: string,
  draft: string | ComposerDraft,
  now = Date.now(),
): void {
  const entry: ComposerDraft = typeof draft === "string" ? { text: draft } : draft;
  const { text, hints, quotedText = "" } = entry;
  const map = readAll();
  const blank = !text.trim() && !quotedText.trim();
  if (blank || text.length + quotedText.length > COMPOSER_DRAFT_MAX_CHARS) {
    if (!(key in map)) return;
    delete map[key];
    writeAll(map);
    return;
  }
  const current = map[key];
  if (
    current?.text === text &&
    (current.quotedText ?? "") === quotedText &&
    sameHints(current.hints, hints)
  ) {
    return;
  }
  const stored = compactChipHints(hints);
  map[key] = {
    text,
    updatedAt: now,
    ...(stored ? { hints: stored } : {}),
    ...(quotedText ? { quotedText } : {}),
  };
  const keys = Object.keys(map);
  if (keys.length > COMPOSER_DRAFT_MAX_ENTRIES) {
    keys
      .sort((a, b) => map[a].updatedAt - map[b].updatedAt)
      .slice(0, keys.length - COMPOSER_DRAFT_MAX_ENTRIES)
      .forEach((stale) => delete map[stale]);
  }
  writeAll(map);
}
