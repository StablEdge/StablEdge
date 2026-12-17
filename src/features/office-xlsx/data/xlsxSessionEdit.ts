/**
 * Excel Canvas 会话编辑的收发层（设计 4.2、附录 A.1 / A.4，批 2）：把编辑 op 发给 worker 的 xlsx.session.edit。
 * - 串行：同一时刻只有一个请求在途，baseRev 取上一次回包的 rev；对不上 worker 回 OFFICE_OP_INVALID（出现即 bug）。
 * - 回包落地：补丁写进块缓存，失效块标旧，layoutChanged 的表整表作废；sheetsChanged / newStyles 经 onResult 交给调用方。
 * - partial：牵连公式没当场算完时，隔 XLSX_PARTIAL_POLL_MS 发一次空 ops 轮询，直到 partial 变回 false。
 * - 会话丢了（OFFICE_XLSX_SESSION_GONE）：经 reopen 重开，按草稿日志重放后再发这一批，用户无感。
 *   批 1 句柄自己重开（读块时发现、保存后原地换底稿）时调 handleReopen，同样重放；同一次重开只重放一遍。
 *   保存流程必须先清空草稿日志再换底稿，否则已保存的改动会被重放第二遍。
 * - 用户动作（run）开头清掉复制 / 剪切虚线框（A.4：批 2 在 run 内和 Esc 时清）；轮询和重放不清。
 * 撤销栈和草稿日志在上层，本文件只管收发。
 */
import type {
  XlsxEditRequest,
  XlsxEditResult,
  XlsxSessionOpenResult,
} from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { invokeCmd, isErrorCode } from "../../../platform/invoke";
import type { XlsxBlockCache } from "./blockCacheTypes";
import type { XlsxEditOp, XlsxOfficeOp } from "./editOps";

/** 一次 edit 最多带的缓存块数；同 Rust `xlsx_session_edit.rs::XLSX_EDIT_MAX_CACHED_BLOCKS`。 */
export const XLSX_MAX_CACHED_BLOCKS_PER_EDIT = 64;
/** partial 时轮询后台补算结果的间隔。 */
export const XLSX_PARTIAL_POLL_MS = 300;

export function xlsxSessionEditCommand(request: XlsxEditRequest): Promise<XlsxEditResult> {
  return invokeCmd(CMD.OFFICE_XLSX_EDIT, { request });
}

export type XlsxSessionEditDeps = {
  /** 当前会话 id（重开后可能变）。 */
  sessionId(): string;
  /** 开会话时的 rev。 */
  initialRev: number;
  blockCache: XlsxBlockCache;
  /** 会话丢了时重开（批 1 句柄 reopen(goneSessionId)），传失败那次用的会话号，返回新的打开结果。 */
  reopen(goneSessionId: string): Promise<XlsxSessionOpenResult>;
  /** 草稿日志里净生效的 op，重开后按序重放。 */
  replayOps(): XlsxOfficeOp[];
  clearClipboardMark(): void;
  /** 每个回包（含轮询、重放）落地后调用：处理 sheetsChanged、newStyles、layoutChanged 的后续。 */
  onResult?(result: XlsxEditResult): void;
  /** 测试注入；默认调 office_xlsx_edit。 */
  send?(request: XlsxEditRequest): Promise<XlsxEditResult>;
};

export class XlsxSessionEdit {
  private revValue: number;
  private queue: Promise<unknown> = Promise.resolve();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOpen: XlsxSessionOpenResult | null = null;
  private disposed = false;

  constructor(private readonly deps: XlsxSessionEditDeps) {
    this.revValue = deps.initialRev;
  }

  /** worker 确认过的最新 rev。 */
  get rev(): number {
    return this.revValue;
  }

  /** 发一批用户动作的 op；按调用顺序串行，前一批失败不影响后一批。 */
  run(ops: XlsxEditOp[]): Promise<XlsxEditResult> {
    this.deps.clearClipboardMark();
    return this.enqueue(() => this.sendRecovering(ops));
  }

  /** 批 1 句柄重开会话后通知（SESSION_GONE 自动重开、保存后原地换底稿）。 */
  handleReopen(open: XlsxSessionOpenResult): Promise<void> {
    return this.enqueue(() => this.replay(open));
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      if (this.disposed) throw new Error("xlsx session edit is disposed");
      return task();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async sendRecovering(ops: XlsxEditOp[]): Promise<XlsxEditResult> {
    const sentSessionId = this.deps.sessionId();
    try {
      return await this.send(ops);
    } catch (error) {
      if (!isErrorCode(error, ERROR_CODE.OFFICE_XLSX_SESSION_GONE)) throw error;
      await this.replay(await this.deps.reopen(sentSessionId));
      return this.send(ops);
    }
  }

  /** 重开后：rev 换成新会话的，把草稿日志整批重放一遍。同一个打开结果只重放一次。 */
  private async replay(open: XlsxSessionOpenResult): Promise<void> {
    if (open === this.lastOpen) return;
    this.lastOpen = open;
    this.revValue = open.rev;
    const ops = this.deps.replayOps();
    if (ops.length > 0) await this.send(ops);
  }

  private async send(ops: XlsxEditOp[]): Promise<XlsxEditResult> {
    const request: XlsxEditRequest = {
      sessionId: this.deps.sessionId(),
      baseRev: this.revValue,
      ops,
      cachedBlocks: this.deps.blockCache.cachedKeys(XLSX_MAX_CACHED_BLOCKS_PER_EDIT),
    };
    const result = await (this.deps.send ?? xlsxSessionEditCommand)(request);
    this.apply(result);
    return result;
  }

  private apply(result: XlsxEditResult): void {
    this.revValue = result.rev;
    const cache = this.deps.blockCache;
    if (result.patches.length > 0) cache.applyPatches(result.patches, result.rev);
    if (result.invalidBlocks.length > 0) cache.invalidate(result.invalidBlocks);
    for (const sheetId of result.layoutChanged) cache.invalidateSheet(sheetId);
    this.deps.onResult?.(result);
    if (result.partial) this.schedulePoll();
  }

  /** 轮询失败（含会话丢了）不报：下一次用户动作会重开并重放。 */
  private schedulePoll(): void {
    if (this.pollTimer !== null || this.disposed) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.enqueue(() => this.send([])).catch(() => undefined);
    }, XLSX_PARTIAL_POLL_MS);
  }
}
