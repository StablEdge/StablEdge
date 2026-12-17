/**
 * 撤销 / 重做一步（纯逻辑，依赖注入，便于单测）。做法照 Word 的 docxHistory，两套 0.4.6 再合并。
 *
 * 1. 没保存的改动（打字、改格式）：把 model 设回这一步之前 / 之后的快照，不写盘。
 * 2. 写盘条目（批注等立即写盘的操作）：先核对磁盘字节和编辑器当前的基线一致（对不上就中止，栈不变），
 *    再用空 ChangeSet 把记录的那份字节原样写回（worker 对空 ChangeSet 原样返回输入，经版本记录留档），
 *    写后逐字节核对，按写出的内容重新解析换基线。
 * 3. 保存点对用户透明：撤销时栈顶是保存点、下面是改动 → 两条合成一步；重做对称（先改动后保存点）。
 *    撤销保存点后 model 回到保存前那份没保存的状态；重做保存点后 model 是按保存后的文件解析出来的。
 * 4. 任何环节失败都回到按键前的状态（必要时把字节写回去），栈不变；只有字节核对不上时清空历史。
 */
import type { OfficeSaveResult } from "../../../../../features/office-save/officeSaveService";
import type { PptxModel } from "../model/pptxModel";
import {
  PPTX_HISTORY_DIRECTION,
  PPTX_HISTORY_ENTRY,
  clearPptxHistory,
  commitPptxHistoryStep,
  getPptxHistory,
  samePptxBytes,
  type PptxHistoryDirection,
  type PptxHistoryEntry,
  type PptxHistoryState,
  type PptxWriteEntry,
} from "./pptxHistoryStore";

export const PPTX_HISTORY_FAILURE = {
  EMPTY: "empty",
  CONFLICT: "conflict",
  STALE: "stale",
  WRITE_FAILED: "writeFailed",
  MISMATCH: "mismatch",
  RELOAD_FAILED: "reloadFailed",
} as const;
export type PptxHistoryFailure = (typeof PPTX_HISTORY_FAILURE)[keyof typeof PPTX_HISTORY_FAILURE];

/** wrote：这一步把文件写回去了；slideIndex：改动所在的页，纯写盘的步（批注）没有。 */
export type PptxHistoryOutcome =
  | { ok: true; wrote: boolean; slideIndex: number | null }
  | { ok: false; reason: PptxHistoryFailure; error?: unknown };

/** 编辑会话的读写口：取值用函数，保证每一步读到的是最新状态。 */
export interface PptxHistoryPort {
  baseDataUrl: () => string | null;
  model: () => PptxModel | null;
  isDirty: () => boolean;
  setModel: (model: PptxModel) => void;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: PptxModel) => void;
}

export interface PptxHistoryDeps {
  readDisk: () => Promise<string>;
  /** 用空 ChangeSet 把这份字节写回文件，返回写后读回的磁盘内容。 */
  write: (
    dataUrl: string,
    onWritten: (result: OfficeSaveResult) => void,
  ) => Promise<OfficeSaveResult>;
  parse: (dataUrl: string) => Promise<PptxModel>;
}

interface StepContext {
  path: string;
  direction: PptxHistoryDirection;
  port: PptxHistoryPort;
  deps: PptxHistoryDeps;
  /** 按键前的状态：失败时回到这里。 */
  snapshot: { base: string; model: PptxModel | null };
}

const fail = (reason: PptxHistoryFailure, error?: unknown): PptxHistoryOutcome => ({
  ok: false,
  reason,
  error,
});

const isUndo = (direction: PptxHistoryDirection) => direction === PPTX_HISTORY_DIRECTION.UNDO;

const isEdit = (entry: PptxHistoryEntry | undefined) => entry?.kind === PPTX_HISTORY_ENTRY.EDIT;

/** 保存点：没有操作名的写盘条目。 */
const isSavePoint = (entry: PptxHistoryEntry | undefined) =>
  entry?.kind === PPTX_HISTORY_ENTRY.WRITE && entry.label === null;

/** 这一步要依次生效的条目：1 条，或「保存点 + 改动」合成的 2 条；栈空返回空数组。 */
export function planPptxHistoryStep(
  state: PptxHistoryState,
  direction: PptxHistoryDirection,
): PptxHistoryEntry[] {
  const stack = isUndo(direction) ? state.undo : state.redo;
  const top = stack[stack.length - 1];
  if (!top) return [];
  const next = stack[stack.length - 2];
  if (isUndo(direction) && isSavePoint(top) && next && isEdit(next)) return [top, next];
  if (!isUndo(direction) && isEdit(top) && next && isSavePoint(next)) return [top, next];
  return [top];
}

export function canStepPptxHistory(
  state: PptxHistoryState,
  direction: PptxHistoryDirection,
): boolean {
  return (isUndo(direction) ? state.undo : state.redo).length > 0;
}

/** 这一步开始前编辑器应处在的字节基线。 */
function expectedBase(entry: PptxHistoryEntry, direction: PptxHistoryDirection): string {
  if (entry.kind === PPTX_HISTORY_ENTRY.EDIT) return entry.base;
  return isUndo(direction) ? entry.after : entry.before;
}

/** 合成步里改动条目的基线必须是保存点保存前的字节。 */
function planConsistent(plan: readonly PptxHistoryEntry[]): boolean {
  let write: string | null = null;
  let edit: string | null = null;
  for (const entry of plan) {
    if (entry.kind === PPTX_HISTORY_ENTRY.WRITE) write = entry.before;
    else edit = entry.base;
  }
  return write === null || edit === null || samePptxBytes(edit, write);
}

function restoreLocal(ctx: StepContext): void {
  if (ctx.snapshot.model) ctx.port.setModel(ctx.snapshot.model);
}

/** 写盘之后失败：把按键前的字节写回去并恢复界面；写不回去就以磁盘为准、清空历史。 */
async function rollbackWrite(ctx: StepContext, written: string): Promise<void> {
  const { port, deps, snapshot } = ctx;
  try {
    const back = await deps.write(snapshot.base, port.noteWritten);
    if (!samePptxBytes(back.dataUrl, snapshot.base)) throw new Error("rollback bytes differ");
    port.rebase(back.dataUrl);
    restoreLocal(ctx);
  } catch {
    port.rebase(written);
    clearPptxHistory(ctx.path);
  }
}

async function applyWrite(
  ctx: StepContext,
  entry: PptxWriteEntry,
): Promise<PptxHistoryOutcome | null> {
  const { port, deps } = ctx;
  const undoing = isUndo(ctx.direction);
  const target = undoing ? entry.before : entry.after;
  let result: OfficeSaveResult;
  try {
    result = await deps.write(target, port.noteWritten);
  } catch (error) {
    restoreLocal(ctx);
    return fail(PPTX_HISTORY_FAILURE.WRITE_FAILED, error);
  }
  if (!samePptxBytes(result.dataUrl, target)) {
    // 宿主没能逐字节写回（例如 worker 还是旧版本）：以磁盘为准，历史已不可信。
    clearPptxHistory(ctx.path);
    port.rebase(result.dataUrl, await deps.parse(result.dataUrl).catch(() => undefined));
    return fail(PPTX_HISTORY_FAILURE.MISMATCH);
  }
  let parsed: PptxModel;
  try {
    parsed = await deps.parse(result.dataUrl);
  } catch (error) {
    await rollbackWrite(ctx, result.dataUrl);
    return fail(PPTX_HISTORY_FAILURE.RELOAD_FAILED, error);
  }
  port.rebase(result.dataUrl, parsed);
  if (undoing && entry.dirtyModel) port.setModel(entry.dirtyModel);
  return null;
}

/**
 * 走一步。条目记录的字节基线和编辑器当前的对不上，或栈顶是写盘条目而编辑器里却有没记进栈的
 * 未保存改动（正常都不会出现）时，历史已不可信：清空，model 和文件都不动。
 */
export async function runPptxHistoryStep(
  direction: PptxHistoryDirection,
  path: string,
  port: PptxHistoryPort,
  deps: PptxHistoryDeps,
): Promise<PptxHistoryOutcome> {
  const plan = planPptxHistoryStep(getPptxHistory(path), direction);
  const first = plan[0];
  if (!first) return fail(PPTX_HISTORY_FAILURE.EMPTY);
  const base = port.baseDataUrl();
  const untracked = first.kind === PPTX_HISTORY_ENTRY.WRITE && port.isDirty();
  if (
    !base ||
    untracked ||
    !samePptxBytes(base, expectedBase(first, direction)) ||
    !planConsistent(plan)
  ) {
    clearPptxHistory(path);
    return fail(PPTX_HISTORY_FAILURE.STALE);
  }
  const wrote = plan.some((entry) => entry.kind === PPTX_HISTORY_ENTRY.WRITE);
  if (wrote) {
    try {
      if (!samePptxBytes(await deps.readDisk(), base)) return fail(PPTX_HISTORY_FAILURE.CONFLICT);
    } catch (error) {
      return fail(PPTX_HISTORY_FAILURE.WRITE_FAILED, error);
    }
  }
  const ctx: StepContext = {
    path,
    direction,
    port,
    deps,
    snapshot: { base, model: port.model() },
  };
  // 重做「改动 + 保存点」时改动不必先生效：紧跟着的写盘会按保存后的文件重新解析。
  // 这样写盘期间编辑器不会短暂地变成「有未保存修改」（那时按 Ctrl+S 会和写回撞车）。
  const settledByWrite = wrote && !isUndo(direction);
  let slideIndex: number | null = null;
  for (const entry of plan) {
    if (entry.kind === PPTX_HISTORY_ENTRY.EDIT) {
      if (!settledByWrite) port.setModel(isUndo(direction) ? entry.before : entry.after);
      slideIndex = entry.slideIndex;
      continue;
    }
    const failure = await applyWrite(ctx, entry);
    if (failure) return failure;
  }
  commitPptxHistoryStep(path, direction, plan.length);
  return { ok: true, wrote, slideIndex };
}
