/**
 * 撤销 / 重做一步（纯逻辑，依赖注入，便于单测）：
 *
 * 1. 先提交正在编辑的段落（会作为新的文字条目入栈），再看栈顶。
 * 2. 保存点对用户透明：撤销时栈顶是保存点、下面是文字条目 → 两条合成一步；重做对称（先文字后保存点）。
 * 3. 涉及写盘时先做冲突检查：磁盘字节 ≠ 历史记录的当前字节 → 中止，栈不变。
 * 4. 写盘用空 ChangeSet 把记录的字节原样写回（worker 对空 ChangeSet 原样返回输入，经版本记录留档），
 *    写后核对字节；再按写出的内容重新解析换基线。撤销保存点时把 model 设回保存前的未保存状态。
 * 5. 任何环节失败都回到按键前的状态（必要时把字节写回去），栈不变；只有字节核对不上时清空历史。
 *
 * 撤销 / 重做不做自动保存：未保存的文字修改总在栈顶（第 1 步），按时间顺序应先撤销它们。
 */
import { docxKeysFit } from "../model/docxIdentity";
import { cloneDocxModel, type DocxModel } from "../model/docxModel";
import type { OfficeSaveResult } from "../../office-save/officeSaveService";
import { sameDataUrlBytes, type DocxReviewDeps } from "../ui/review/docxReviewActions";
import {
  DOCX_HISTORY_DIRECTION,
  DOCX_HISTORY_ENTRY,
  clearDocxHistory,
  commitDocxHistoryStep,
  getDocxHistory,
  isSavePoint,
  pushDocxHistory,
  type DocxHistoryDirection,
  type DocxHistoryEntry,
  type DocxHistoryState,
  type DocxWriteEntry,
} from "./docxHistoryStore";

export const DOCX_HISTORY_FAILURE = {
  EMPTY: "empty",
  CONFLICT: "conflict",
  STALE: "stale",
  WRITE_FAILED: "writeFailed",
  MISMATCH: "mismatch",
  RELOAD_FAILED: "reloadFailed",
} as const;
export type DocxHistoryFailure = (typeof DOCX_HISTORY_FAILURE)[keyof typeof DOCX_HISTORY_FAILURE];

export type DocxHistoryOutcome =
  | { ok: true; wrote: boolean }
  | { ok: false; reason: DocxHistoryFailure; error?: unknown };

/** 编辑会话的读写口：取值用函数，保证每一步读到的是最新状态。 */
export interface DocxHistoryPort {
  flush: () => Promise<void>;
  baseDataUrl: () => string | null;
  original: () => DocxModel | null;
  model: () => DocxModel | null;
  isDirty: () => boolean;
  setModel: (model: DocxModel) => void;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: DocxModel) => void;
}

export type DocxHistoryDeps = Pick<DocxReviewDeps, "readDisk" | "write" | "inspect">;

interface StepContext {
  path: string;
  direction: DocxHistoryDirection;
  port: DocxHistoryPort;
  deps: DocxHistoryDeps;
  /** 按键前的状态：失败时回到这里。 */
  snapshot: { base: string; original: DocxModel | null; model: DocxModel | null };
}

const fail = (reason: DocxHistoryFailure, error?: unknown): DocxHistoryOutcome => ({
  ok: false,
  reason,
  error,
});

const isUndo = (direction: DocxHistoryDirection) => direction === DOCX_HISTORY_DIRECTION.UNDO;

function stackOf(state: DocxHistoryState, direction: DocxHistoryDirection) {
  return isUndo(direction) ? state.undo : state.redo;
}

/** 这一步要依次生效的条目：1 条，或「保存点 + 文字」合成的 2 条。 */
export function planDocxHistoryStep(
  state: DocxHistoryState,
  direction: DocxHistoryDirection,
): DocxHistoryEntry[] {
  const stack = stackOf(state, direction);
  const top = stack[stack.length - 1];
  if (!top) return [];
  const next = stack[stack.length - 2];
  if (isUndo(direction) && isSavePoint(top) && next?.kind === DOCX_HISTORY_ENTRY.TEXT) {
    return [top, next];
  }
  if (!isUndo(direction) && top.kind === DOCX_HISTORY_ENTRY.TEXT && isSavePoint(next)) {
    return [top, next];
  }
  return [top];
}

/** 这一步开始前编辑器应处在的字节基线。 */
function expectedBase(entry: DocxHistoryEntry, direction: DocxHistoryDirection): string {
  if (entry.kind === DOCX_HISTORY_ENTRY.TEXT) return entry.base;
  return isUndo(direction) ? entry.after : entry.before;
}

/** 合成步里文字条目的基线必须是保存点保存前的字节。 */
function planConsistent(plan: readonly DocxHistoryEntry[]): boolean {
  const write = plan.find((entry) => entry.kind === DOCX_HISTORY_ENTRY.WRITE);
  const text = plan.find((entry) => entry.kind === DOCX_HISTORY_ENTRY.TEXT);
  return !write || !text || sameDataUrlBytes(text.base, write.before);
}

/**
 * 栈顶是写入、编辑器却有未保存修改（栈里没记到的改动，正常不会出现）：先补记成文字条目，
 * 这一步就撤销它，不丢内容也不打乱时间顺序。重做时补记会清空重做栈。
 */
function recordUntrackedEdit(path: string, direction: DocxHistoryDirection, port: DocxHistoryPort) {
  const stack = stackOf(getDocxHistory(path), direction);
  if (!port.isDirty() || stack[stack.length - 1]?.kind !== DOCX_HISTORY_ENTRY.WRITE) return;
  const base = port.baseDataUrl();
  const original = port.original();
  const model = port.model();
  if (!base || !original || !model) return;
  pushDocxHistory(path, {
    kind: DOCX_HISTORY_ENTRY.TEXT,
    base,
    before: cloneDocxModel(original),
    after: model,
  });
}

function restoreLocal(ctx: StepContext): void {
  if (ctx.snapshot.model) ctx.port.setModel(ctx.snapshot.model);
}

/** 写盘之后失败：把按键前的字节写回去并恢复界面；写不回去就以磁盘为准、清空历史。 */
async function rollbackWrite(ctx: StepContext, written: string): Promise<void> {
  const { port, deps, snapshot } = ctx;
  try {
    const back = await deps.write(snapshot.base, [], port.noteWritten);
    if (!sameDataUrlBytes(back.dataUrl, snapshot.base)) throw new Error("rollback bytes differ");
    port.rebase(back.dataUrl, snapshot.original ?? undefined);
    restoreLocal(ctx);
  } catch {
    port.rebase(written);
    clearDocxHistory(ctx.path);
  }
}

async function applyWrite(
  ctx: StepContext,
  entry: DocxWriteEntry,
): Promise<DocxHistoryOutcome | null> {
  const { port, deps } = ctx;
  const target = isUndo(ctx.direction) ? entry.before : entry.after;
  let result: OfficeSaveResult;
  try {
    result = await deps.write(target, [], port.noteWritten);
  } catch (error) {
    restoreLocal(ctx);
    return fail(DOCX_HISTORY_FAILURE.WRITE_FAILED, error);
  }
  if (!sameDataUrlBytes(result.dataUrl, target)) {
    // 宿主没能逐字节写回（例如 worker 还是旧版本）：以磁盘为准，历史已不可信。
    clearDocxHistory(ctx.path);
    port.rebase(
      result.dataUrl,
      await deps.inspect(result.dataUrl, ctx.snapshot.original).catch(() => undefined),
    );
    return fail(DOCX_HISTORY_FAILURE.MISMATCH);
  }
  let parsed: DocxModel;
  try {
    // 目标字节一般登记过 key（docxIdentityBaselines），hint 只在缓存被挤掉时兵底。
    parsed = await deps.inspect(result.dataUrl, ctx.snapshot.original);
  } catch (error) {
    await rollbackWrite(ctx, result.dataUrl);
    return fail(DOCX_HISTORY_FAILURE.RELOAD_FAILED, error);
  }
  port.rebase(result.dataUrl, parsed);
  if (isUndo(ctx.direction) && entry.dirtyModel) {
    // 字节对上但 key 重新发过（基线缓存被挤掉且 hint 没对上）：旧 key 的未保存状态接不上，历史作废。
    if (!docxKeysFit(parsed, entry.dirtyModel)) {
      clearDocxHistory(ctx.path);
      return fail(DOCX_HISTORY_FAILURE.MISMATCH);
    }
    port.setModel(entry.dirtyModel);
  }
  return null;
}

export async function runDocxHistoryStep(
  direction: DocxHistoryDirection,
  path: string,
  port: DocxHistoryPort,
  deps: DocxHistoryDeps,
): Promise<DocxHistoryOutcome> {
  await port.flush();
  recordUntrackedEdit(path, direction, port);
  const plan = planDocxHistoryStep(getDocxHistory(path), direction);
  const first = plan[0];
  if (!first) return fail(DOCX_HISTORY_FAILURE.EMPTY);
  const base = port.baseDataUrl();
  if (!base || !sameDataUrlBytes(base, expectedBase(first, direction)) || !planConsistent(plan)) {
    clearDocxHistory(path);
    return fail(DOCX_HISTORY_FAILURE.STALE);
  }
  const wrote = plan.some((entry) => entry.kind === DOCX_HISTORY_ENTRY.WRITE);
  if (wrote) {
    try {
      if (!sameDataUrlBytes(await deps.readDisk(), base))
        return fail(DOCX_HISTORY_FAILURE.CONFLICT);
    } catch (error) {
      return fail(DOCX_HISTORY_FAILURE.WRITE_FAILED, error);
    }
  }
  const ctx: StepContext = {
    path,
    direction,
    port,
    deps,
    snapshot: { base, original: port.original(), model: port.model() },
  };
  for (const entry of plan) {
    if (entry.kind === DOCX_HISTORY_ENTRY.TEXT) {
      port.setModel(isUndo(direction) ? entry.before : entry.after);
      continue;
    }
    const failure = await applyWrite(ctx, entry);
    if (failure) return failure;
  }
  commitDocxHistoryStep(path, direction, plan.length);
  return { ok: true, wrote };
}
