/**
 * PPT 编辑器的撤销栈（模块级，按文件路径）：文字 / 格式改动、保存点、立即写盘的操作（批注等）
 * 共用一套，按时间顺序。做法照 Word 的 docxHistoryStore，两套 0.4.6 再合并。
 *
 * - 只在本进程内存里，不落盘；切标签（编辑器卸载）后保留，切回来接着用。
 * - 文件被外部改过（重新解析时字节对不上）或卸载时还有未保存修改、且草稿已丢 → 清空
 *   （见 syncPptxHistoryOnLoad）。
 * - 每个文件最多 PPTX_HISTORY_LIMIT 步；写盘条目各存一份完整文件，另有总长度上限，超出丢最旧的步。
 *   最多保留 PPTX_HISTORY_FILE_MAX 个文件，按最近使用淘汰。
 * 本模块不依赖任何 store 与 React，便于单测。
 */
import type { PptxModel } from "../model/pptxModel";

export const PPTX_HISTORY_LIMIT = 100;
export const PPTX_HISTORY_FILE_MAX = 16;
/** 一个文件的历史里，写盘条目存的文件内容（data URL）总长度上限。 */
export const PPTX_HISTORY_WRITE_CHARS_MAX = 128 * 1024 * 1024;
/** 拖动取色器这类连续改动：同类改动间隔在这之内并成一步。 */
export const PPTX_HISTORY_MERGE_MS = 800;

export const PPTX_HISTORY_ENTRY = { EDIT: "edit", WRITE: "write" } as const;
export const PPTX_HISTORY_DIRECTION = { UNDO: "undo", REDO: "redo" } as const;
export type PptxHistoryDirection =
  (typeof PPTX_HISTORY_DIRECTION)[keyof typeof PPTX_HISTORY_DIRECTION];

/** 一次没保存的改动（打字、改格式）：同一份字节基线上的 model 前后快照。 */
export interface PptxEditEntry {
  kind: typeof PPTX_HISTORY_ENTRY.EDIT;
  base: string;
  before: PptxModel;
  after: PptxModel;
  /** 改动所在的页：撤销 / 重做时翻到这一页。 */
  slideIndex: number;
  /** 并步用：mergeKey 相同、时间（at，毫秒）相近的连续改动并成一步。 */
  mergeKey?: string;
  at?: number;
}

/** 一次写盘：前后两份完整字节（data URL）。保存点另带保存前的未保存 model。 */
export interface PptxWriteEntry {
  kind: typeof PPTX_HISTORY_ENTRY.WRITE;
  /** 显示给用户的操作名（已翻译）；保存点没有名字，为 null。 */
  label: string | null;
  before: string;
  after: string;
  dirtyModel?: PptxModel;
}

export type PptxHistoryEntry = PptxEditEntry | PptxWriteEntry;

export interface PptxHistoryState {
  undo: readonly PptxHistoryEntry[];
  redo: readonly PptxHistoryEntry[];
  /** 历史认为当前所在的字节基线；重新解析时据此判断文件有没有被外部改过。 */
  base: string | null;
  /** 编辑器最近一次报告的未保存状态（卸载后保留）。 */
  dirty: boolean;
}

const EMPTY_STATE: PptxHistoryState = { undo: [], redo: [], base: null, dirty: false };

/** Map 的插入顺序即最近使用顺序。 */
const histories = new Map<string, PptxHistoryState>();
const busyPaths = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function put(path: string, state: PptxHistoryState): void {
  histories.delete(path);
  histories.set(path, state);
  while (histories.size > PPTX_HISTORY_FILE_MAX) {
    const oldest = histories.keys().next().value;
    if (oldest === undefined) break;
    histories.delete(oldest);
  }
  emit();
}

/** 两个 data URL 的字节是否相同（只比 base64 正文，前缀的 MIME 写法不同不算）。 */
export function samePptxBytes(a: string, b: string): boolean {
  return a === b || a.slice(a.indexOf(",") + 1) === b.slice(b.indexOf(",") + 1);
}

/** 条目生效后所在的字节基线（撤销看 before，重做 / 新入栈看 after）。 */
export function baseAfter(entry: PptxHistoryEntry, direction: PptxHistoryDirection): string {
  if (entry.kind === PPTX_HISTORY_ENTRY.EDIT) return entry.base;
  return direction === PPTX_HISTORY_DIRECTION.UNDO ? entry.before : entry.after;
}

/** 只留最近 PPTX_HISTORY_LIMIT 步，且写盘条目的文件内容总长度不超上限（从最新往回数）。 */
function trimmed(entries: PptxHistoryEntry[]): PptxHistoryEntry[] {
  let start = Math.max(0, entries.length - PPTX_HISTORY_LIMIT);
  let chars = 0;
  for (let index = entries.length - 1; index >= start; index -= 1) {
    const entry = entries[index];
    if (entry.kind !== PPTX_HISTORY_ENTRY.WRITE) continue;
    chars += entry.after.length;
    if (chars > PPTX_HISTORY_WRITE_CHARS_MAX) {
      start = index + 1;
      break;
    }
  }
  return start === 0 ? entries : entries.slice(start);
}

/** 新改动能并进栈顶那一步时，返回并好的条目（起点取栈顶的 before）。 */
function mergedInto(top: PptxHistoryEntry | undefined, entry: PptxEditEntry): PptxEditEntry | null {
  if (top?.kind !== PPTX_HISTORY_ENTRY.EDIT || !entry.mergeKey) return null;
  if (top.mergeKey !== entry.mergeKey || top.after !== entry.before || top.base !== entry.base)
    return null;
  if (top.at === undefined || entry.at === undefined) return null;
  if (entry.at - top.at > PPTX_HISTORY_MERGE_MS) return null;
  return { ...entry, before: top.before };
}

export function getPptxHistory(path: string): PptxHistoryState {
  return histories.get(path) ?? EMPTY_STATE;
}

/** 新操作入栈：清空重做栈；超出上限丢最旧的。字节没变的写入（空保存）不入栈。 */
export function pushPptxHistory(path: string, entry: PptxHistoryEntry): void {
  if (entry.kind === PPTX_HISTORY_ENTRY.WRITE && samePptxBytes(entry.before, entry.after)) return;
  const state = getPptxHistory(path);
  const merged =
    entry.kind === PPTX_HISTORY_ENTRY.EDIT
      ? mergedInto(state.undo[state.undo.length - 1], entry)
      : null;
  const kept = merged ? state.undo.slice(0, -1) : state.undo;
  put(path, {
    ...state,
    undo: trimmed([...kept, merged ?? entry]),
    redo: [],
    base: baseAfter(entry, PPTX_HISTORY_DIRECTION.REDO),
  });
}

/**
 * 立即写盘的操作（批注的新建 / 回复 / 修改 / 解决 / 删除等）写完后登记一步。
 * label 传已翻译好的操作名；before / after 是写盘前后的整份文件（data URL）。
 */
export function pushPptxWriteHistory(
  path: string,
  write: { label: string; before: string; after: string },
): void {
  pushPptxHistory(path, { kind: PPTX_HISTORY_ENTRY.WRITE, ...write });
}

/** 保存点（手动保存、写盘操作前的自动保存）：带保存前的字节与未保存的 model。 */
export function pushPptxSavePoint(
  path: string,
  saved: { before: string; after: string; dirtyModel: PptxModel },
): void {
  pushPptxHistory(path, { kind: PPTX_HISTORY_ENTRY.WRITE, label: null, ...saved });
}

/** 一步撤销 / 重做成功后：把栈顶 count 条依次挪到另一个栈。 */
export function commitPptxHistoryStep(
  path: string,
  direction: PptxHistoryDirection,
  count: number,
): void {
  const state = getPptxHistory(path);
  const undoing = direction === PPTX_HISTORY_DIRECTION.UNDO;
  const source = [...(undoing ? state.undo : state.redo)];
  const target = [...(undoing ? state.redo : state.undo)];
  let base = state.base;
  for (let index = 0; index < count; index += 1) {
    const entry = source.pop();
    if (!entry) break;
    target.push(entry);
    base = baseAfter(entry, direction);
  }
  const kept = target.slice(-PPTX_HISTORY_LIMIT);
  put(path, { ...state, undo: undoing ? source : kept, redo: undoing ? kept : source, base });
}

export function clearPptxHistory(path: string): void {
  if (!histories.has(path)) return;
  histories.delete(path);
  emit();
}

/** 编辑器报告未保存状态；没有历史时不建条目。 */
export function notePptxHistoryDirty(path: string, dirty: boolean): void {
  const state = histories.get(path);
  if (!state || state.dirty === dirty) return;
  histories.set(path, { ...state, dirty });
}

/**
 * 编辑器按磁盘重新解析了一份字节（首次打开、切回标签且没有草稿、外部重载、恢复版本）：
 * 字节与历史基线一致且上次离开时没有未保存修改，历史仍然成立；否则清空。
 */
export function syncPptxHistoryOnLoad(path: string, dataUrl: string): void {
  const state = histories.get(path);
  if (!state) return;
  const consistent = !state.dirty && state.base !== null && samePptxBytes(state.base, dataUrl);
  if (!consistent) clearPptxHistory(path);
}

export function isPptxHistoryBusy(path: string): boolean {
  return busyPaths.has(path);
}

/**
 * 撤销 / 重做和立即写盘的操作共用的互斥：同一个文件同一时间只跑一个。
 * 已经有一个在跑时不执行 task，返回 `{ ran: false }`。
 */
export async function runPptxExclusive<T>(
  path: string,
  task: () => Promise<T>,
): Promise<{ ran: true; value: T } | { ran: false }> {
  if (busyPaths.has(path)) return { ran: false };
  busyPaths.add(path);
  emit();
  try {
    return { ran: true, value: await task() };
  } finally {
    busyPaths.delete(path);
    emit();
  }
}

export function subscribePptxHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 测试用：清空全部文件的历史。 */
export function clearAllPptxHistory(): void {
  histories.clear();
  busyPaths.clear();
  emit();
}
