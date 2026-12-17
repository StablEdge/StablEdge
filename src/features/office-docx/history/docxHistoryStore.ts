/**
 * docx 编辑器的撤销栈（模块级，按文件路径）：修订 / 批注写入、保存点与文字编辑共用一套，按时间顺序。
 *
 * - 只在本进程内存里，不落盘；切标签（编辑器卸载）后保留，切回来接着用。
 * - 文件被外部改过（重新解析时字节对不上）或卸载时还有未保存修改、且草稿已丢 → 清空（见 syncDocxHistoryOnLoad）。
 * - 每个文件最多 DOCX_HISTORY_LIMIT 条，超出丢最旧的；最多保留 DOCX_HISTORY_FILE_MAX 个文件，按最近使用淘汰。
 * 本模块不依赖任何 store 与 React，便于单测。
 */
import { DOCX_HISTORY_FILE_MAX, DOCX_HISTORY_LIMIT } from "../constants";
import type { DocxModel } from "../model/docxModel";
import { sameDataUrlBytes, type DocxReviewIntent } from "../ui/review/docxReviewActions";

export const DOCX_HISTORY_ENTRY = { TEXT: "text", WRITE: "write" } as const;
/** 保存点（手动保存、修订操作前的自动保存）：对用户透明，撤销 / 重做时和相邻的文字条目合成一步。 */
export const DOCX_HISTORY_SAVE_LABEL = "save";
export type DocxHistoryLabel = DocxReviewIntent["kind"] | typeof DOCX_HISTORY_SAVE_LABEL;

/** 一次段落提交：同一份字节基线上的 model 前后快照。 */
export interface DocxTextEntry {
  kind: typeof DOCX_HISTORY_ENTRY.TEXT;
  base: string;
  before: DocxModel;
  after: DocxModel;
}

/** 一次写盘：前后两份完整字节（data URL）。保存点另带保存前的未保存 model。 */
export interface DocxWriteEntry {
  kind: typeof DOCX_HISTORY_ENTRY.WRITE;
  label: DocxHistoryLabel;
  before: string;
  after: string;
  dirtyModel?: DocxModel;
}

export type DocxHistoryEntry = DocxTextEntry | DocxWriteEntry;

export interface DocxHistoryState {
  undo: readonly DocxHistoryEntry[];
  redo: readonly DocxHistoryEntry[];
  /** 历史认为当前所在的字节基线；重新解析时据此判断文件有没有被外部改过。 */
  base: string | null;
  /** 编辑器最近一次报告的未保存状态（卸载后保留）。 */
  dirty: boolean;
}

export const DOCX_HISTORY_DIRECTION = { UNDO: "undo", REDO: "redo" } as const;
export type DocxHistoryDirection =
  (typeof DOCX_HISTORY_DIRECTION)[keyof typeof DOCX_HISTORY_DIRECTION];

const EMPTY_STATE: DocxHistoryState = { undo: [], redo: [], base: null, dirty: false };

/** Map 的插入顺序即最近使用顺序。 */
const histories = new Map<string, DocxHistoryState>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function put(path: string, state: DocxHistoryState): void {
  histories.delete(path);
  histories.set(path, state);
  while (histories.size > DOCX_HISTORY_FILE_MAX) {
    const oldest = histories.keys().next().value;
    if (oldest === undefined) break;
    histories.delete(oldest);
  }
  emit();
}

export function isSavePoint(entry: DocxHistoryEntry | undefined): entry is DocxWriteEntry {
  return entry?.kind === DOCX_HISTORY_ENTRY.WRITE && entry.label === DOCX_HISTORY_SAVE_LABEL;
}

/** 条目生效后所在的字节基线（撤销看 before，重做 / 新入栈看 after）。 */
export function baseAfter(entry: DocxHistoryEntry, direction: DocxHistoryDirection): string {
  if (entry.kind === DOCX_HISTORY_ENTRY.TEXT) return entry.base;
  return direction === DOCX_HISTORY_DIRECTION.UNDO ? entry.before : entry.after;
}

export function getDocxHistory(path: string): DocxHistoryState {
  return histories.get(path) ?? EMPTY_STATE;
}

/** 新操作入栈：清空重做栈；超出上限丢最旧的。字节没变的写入（空保存）不入栈。 */
export function pushDocxHistory(path: string, entry: DocxHistoryEntry): void {
  if (entry.kind === DOCX_HISTORY_ENTRY.WRITE && sameDataUrlBytes(entry.before, entry.after))
    return;
  const state = getDocxHistory(path);
  const undo = [...state.undo, entry].slice(-DOCX_HISTORY_LIMIT);
  put(path, { ...state, undo, redo: [], base: baseAfter(entry, DOCX_HISTORY_DIRECTION.REDO) });
}

/** 一步撤销 / 重做成功后：把栈顶 count 条依次挪到另一个栈。 */
export function commitDocxHistoryStep(
  path: string,
  direction: DocxHistoryDirection,
  count: number,
): void {
  const state = getDocxHistory(path);
  const undoing = direction === DOCX_HISTORY_DIRECTION.UNDO;
  const source = [...(undoing ? state.undo : state.redo)];
  const target = [...(undoing ? state.redo : state.undo)];
  let base = state.base;
  for (let index = 0; index < count; index += 1) {
    const entry = source.pop();
    if (!entry) break;
    target.push(entry);
    base = baseAfter(entry, direction);
  }
  const trimmed = target.slice(-DOCX_HISTORY_LIMIT);
  put(path, {
    ...state,
    undo: undoing ? source : trimmed,
    redo: undoing ? trimmed : source,
    base,
  });
}

export function clearDocxHistory(path: string): void {
  if (!histories.has(path)) return;
  histories.delete(path);
  emit();
}

/** 编辑器报告未保存状态；没有历史时不建条目。 */
export function noteDocxHistoryDirty(path: string, dirty: boolean): void {
  const state = histories.get(path);
  if (!state || state.dirty === dirty) return;
  histories.set(path, { ...state, dirty });
}

/**
 * 编辑器按磁盘重新解析了一份字节（首次打开、切回标签且没有草稿、外部重载、恢复版本）：
 * 字节与历史基线一致且上次离开时没有未保存修改，历史仍然成立；否则清空。
 */
export function syncDocxHistoryOnLoad(path: string, dataUrl: string): void {
  const state = histories.get(path);
  if (!state) return;
  const consistent = !state.dirty && state.base !== null && sameDataUrlBytes(state.base, dataUrl);
  if (!consistent) clearDocxHistory(path);
}

export function subscribeDocxHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 测试用：清空全部文件的历史。 */
export function clearAllDocxHistory(): void {
  histories.clear();
  emit();
}
