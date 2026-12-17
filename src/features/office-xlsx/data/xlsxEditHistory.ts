/**
 * 撤销 / 重做与草稿日志接到会话编辑上（设计 11.1 / 11.2，批 2）：纯逻辑，界面经 subscribe + getState 订阅。
 * - apply：用户动作。worker 回包后记一步撤销、草稿日志追加；失败什么都不记。
 * - undo / redo：把这一步的反向 / 正向 op 发给 worker，成功后按 worker 新给的反向 op 提交。
 *   撤销记不进草稿日志（带快照回滚、跨过了保存点）时不发，清掉撤销历史，免得 worker 和日志对不上。
 * - 自身也串行：上一个动作没回包时，下一个 undo 不会取到同一步。
 * - save(task)：在同一个队列里取草稿 op 交给 task 写盘，成功后草稿日志清空、撤销栈记保存点；
 *   保存期间的新动作排在后面，不会被当成已保存清掉。task 里写盘后再触发原地换底稿时，
 *   日志还没清，所以换底稿要放在 save 返回之后（见 xlsxSessionEdit 的重放约定）。
 * - replayOps：给 XlsxSessionEdit 重开会话后重放。
 * - reset：载入磁盘新版本时丢掉全部改动和撤销历史（之后重开会话就不会重放）。
 */
import type { XlsxEditResult } from "../../../generated/commands";
import {
  EMPTY_DRAFT_LOG,
  draftOps,
  isDraftEmpty,
  recordDo,
  recordUndo,
  type DraftLog,
} from "./draftLog";
import type { XlsxEditOp, XlsxOfficeOp } from "./editOps";
import {
  EMPTY_UNDO_STACK,
  commitRedo,
  commitUndo,
  dropUndoHistory,
  markSaved,
  newStep,
  peekRedo,
  peekUndo,
  pushStep,
  type UndoStack,
} from "./undoStack";

export type XlsxEditHistoryState = {
  stack: UndoStack;
  log: DraftLog;
};

export const EMPTY_EDIT_HISTORY: XlsxEditHistoryState = {
  stack: EMPTY_UNDO_STACK,
  log: EMPTY_DRAFT_LOG,
};

export type XlsxEditRunner = { run(ops: XlsxEditOp[]): Promise<XlsxEditResult> };

export class XlsxEditHistory {
  private state: XlsxEditHistoryState;
  private nextStepId: number;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  /** initial：切标签回来时从草稿仓库恢复。 */
  constructor(
    private readonly runner: XlsxEditRunner,
    initial: XlsxEditHistoryState = EMPTY_EDIT_HISTORY,
  ) {
    this.state = initial;
    const ids = [...initial.stack.done, ...initial.stack.undone].map((step) => step.id);
    this.nextStepId = Math.max(0, ...ids) + 1;
  }

  getState = (): XlsxEditHistoryState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** 有没有要保存的改动（撤销回保存点时草稿日志会抵消为空）。 */
  isDirty(): boolean {
    return !isDraftEmpty(this.state.log);
  }

  canUndo(): boolean {
    return peekUndo(this.state.stack) !== null;
  }

  canRedo(): boolean {
    return peekRedo(this.state.stack) !== null;
  }

  replayOps(): XlsxOfficeOp[] {
    return draftOps(this.state.log);
  }

  apply(ops: XlsxOfficeOp[]): Promise<XlsxEditResult> {
    return this.serial(async () => {
      const result = await this.runner.run(ops);
      const step = newStep(this.nextStepId, ops, result.inverse);
      this.nextStepId += 1;
      this.set({
        stack: pushStep(this.state.stack, step),
        log: recordDo(this.state.log, step),
      });
      return result;
    });
  }

  /** 撤销一步；没有可撤销的或撤销不了时返回 null。 */
  undo(): Promise<XlsxEditResult | null> {
    return this.serial(async () => {
      const step = peekUndo(this.state.stack);
      if (!step) return null;
      if (recordUndo(this.state.log, step) === null) {
        this.set({ ...this.state, stack: dropUndoHistory(this.state.stack) });
        return null;
      }
      const result = await this.runner.run(step.inverse);
      this.set({
        stack: commitUndo(this.state.stack, step.id, result.inverse),
        log: recordUndo(this.state.log, step) ?? this.state.log,
      });
      return result;
    });
  }

  redo(): Promise<XlsxEditResult | null> {
    return this.serial(async () => {
      const step = peekRedo(this.state.stack);
      if (!step) return null;
      const result = await this.runner.run(step.forward);
      this.set({
        stack: commitRedo(this.state.stack, step.id, result.inverse),
        log: recordDo(this.state.log, step),
      });
      return result;
    });
  }

  /** task 拿到草稿 op（未压缩）写盘；失败不动状态。草稿为空时 task 仍会被调用，由它决定要不要写。 */
  save<T>(task: (ops: XlsxOfficeOp[]) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const out = await task(draftOps(this.state.log));
      this.set({ stack: markSaved(this.state.stack), log: EMPTY_DRAFT_LOG });
      return out;
    });
  }

  /** 丢掉全部改动和撤销历史；排在队列里，等进行中的动作回包后再清。 */
  reset(): Promise<void> {
    return this.serial(async () => {
      this.set(EMPTY_EDIT_HISTORY);
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private set(next: XlsxEditHistoryState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
