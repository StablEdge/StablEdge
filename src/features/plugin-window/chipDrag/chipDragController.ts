/**
 * 插件窗口壳页里的跨窗口拖拽控制器（拖拽契约 §5）。
 *
 * - 插件发 `chat.chip_drag`：start / end 经窗口中继交主窗口（宿主在中继入口开 / 结会话、
 *   把插件报的坐标换成系统光标落点）；move 只当心跳，不转发坐标；cancel 走信号命令；
 * - 拖拽期间每帧至多一个在途 `plugin_chip_drag_poll`：光标在本窗口内画预览，离开就隐藏
 *   （宿主已把坐标投给主窗口画）；
 * - 松手：插件 iframe 收不到 iframe 外的 pointerup，所以轮询一发现主键松开就发 `release`，
 *   由宿主按自己读到的主键与光标落下（在主窗口内插入，否则取消）。插件自己发的 end 照旧经中继；
 *   两者谁先到算谁，后到的 end 回 `{ inserted: false, delivered: false }`，不报错；
 * - start 的回包和主窗口内拖拽一样，等拖拽真正结束才给 `{ inserted }`：取 release 信号或插件 end
 *   的结果，取消一律 `false`，只生效一次；到 {@link CHIP_DRAG_OUTCOME_FALLBACK_MS} 仍没结果就回 `false`。
 * - 降级：Esc、窗口失焦、读不到光标、中继失败一律取消不重试。
 */
import { logger } from "../../../platform/log";
import {
  PLUGIN_CHIP_DRAG_SIGNAL as SIGNAL,
  type PluginChipDragPollRequest,
  type PluginChipDragPollResult,
  type PluginChipDragSignal,
  type PluginChipDragSignalRequest,
  type PluginChipDragSignalResult,
} from "../../../platform/pluginChipDrag";
import type { PluginChatChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import type { ChipDragPreviewSink } from "./chipDragPreviewStore";
import {
  CHIP_DRAG_ERROR,
  CHIP_DRAG_LOG_TAG as TAG,
  CHIP_DRAG_PARAM as PARAM,
  CHIP_DRAG_OUTCOME_FALLBACK_MS,
  CHIP_DRAG_PHASE as PHASE,
  CHIP_DRAG_POLL_INTERVAL_MS,
  CHIP_DRAG_REASON as REASON,
  RELAY_UNAVAILABLE_HOST_CODE,
} from "./constants";

export interface ChipDragShellDeps {
  /** 经窗口中继交主窗口（`relayPluginWindowMethod`，带壳页核实过的 `user_activated`）。 */
  relay: (params: Record<string, unknown>) => Promise<unknown>;
  poll: (request: PluginChipDragPollRequest) => Promise<PluginChipDragPollResult>;
  signal: (request: PluginChipDragSignalRequest) => Promise<PluginChipDragSignalResult>;
  schedule: (task: () => void, delayMs: number) => () => void;
  preview: ChipDragPreviewSink;
}

interface ActiveDrag {
  dragId: string;
  /** start 中继还在路上；end 要等它（拖得快时 end 可能先到）。 */
  started: Promise<boolean>;
  polling: boolean;
  cancelTimer: (() => void) | null;
  /** 完成插件 start 的回包（拖拽结束才给）；只第一次生效。 */
  finish: (inserted: boolean) => void;
}

/** start 的回包，SDK 据此完成 `startChipDrag`。 */
export interface ChipDragOutcome {
  inserted: boolean;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** 中继不通（主窗口未就绪、超时）换成本功能的码，SDK 据此提示插件改用按钮。 */
function mapRelayError(error: unknown): unknown {
  return errorCode(error) === RELAY_UNAVAILABLE_HOST_CODE
    ? bridgeError(CHIP_DRAG_ERROR.RELAY_UNAVAILABLE, "main window did not respond")
    : error;
}

function declOf(result: unknown): PluginChatChipDecl | null {
  if (typeof result !== "object" || result === null) return null;
  const decl = (result as { decl?: unknown }).decl;
  return typeof decl === "object" && decl !== null ? (decl as PluginChatChipDecl) : null;
}

/** 会话已被别的路径结束（壳页的 release、Esc、失焦、超时）时回给插件 end 的结果。 */
const SETTLED_ELSEWHERE = { inserted: false, delivered: false } as const;

function insertedOf(result: unknown): { inserted: boolean } {
  const inserted =
    typeof result === "object" && result !== null && (result as { inserted?: unknown }).inserted;
  return { inserted: inserted === true };
}

export class ChipDragShellController {
  private active: ActiveDrag | null = null;

  constructor(
    private readonly instanceId: string,
    private readonly deps: ChipDragShellDeps,
  ) {}

  get activeDragId(): string | null {
    return this.active?.dragId ?? null;
  }

  /** 插件发来的一条 `chat.chip_drag`。 */
  async handle(params: Record<string, unknown>): Promise<unknown> {
    const phase = params[PARAM.PHASE];
    const rawDragId = params[PARAM.DRAG_ID];
    const dragId = typeof rawDragId === "string" ? rawDragId : "";
    if (phase === PHASE.START) return this.start(dragId, params);
    if (phase === PHASE.END) return this.end(dragId, params);
    if (phase === PHASE.CANCEL) {
      if (this.isActive(dragId)) this.abort(SIGNAL.CANCEL, REASON.PLUGIN);
      return {};
    }
    // move：坐标一律以宿主读的系统光标为准，插件报的不用。
    return {};
  }

  private isActive(dragId: string): boolean {
    return dragId !== "" && this.active?.dragId === dragId;
  }

  private async start(dragId: string, params: Record<string, unknown>): Promise<ChipDragOutcome> {
    // 新的 start 取代旧的；宿主开新会话时也会让主窗口取消旧的。
    const previous = this.active;
    if (previous) {
      this.stop();
      previous.finish(false);
    }
    let settle: (ok: boolean) => void = () => undefined;
    let finish: (inserted: boolean) => void = () => undefined;
    const outcome = new Promise<ChipDragOutcome>((resolve) => {
      let done = false;
      finish = (inserted) => {
        if (done) return;
        done = true;
        resolve({ inserted });
      };
    });
    const drag: ActiveDrag = {
      dragId,
      started: new Promise<boolean>((resolve) => {
        settle = resolve;
      }),
      polling: false,
      cancelTimer: null,
      finish,
    };
    this.active = drag;
    try {
      const result = await this.deps.relay(params);
      if (this.active !== drag) {
        settle(false);
        drag.finish(false);
        return outcome;
      }
      const decl = declOf(result);
      if (decl) this.deps.preview.show(decl);
      settle(true);
      this.armFallback(drag, outcome);
      this.tick(drag);
      return outcome;
    } catch (error: unknown) {
      settle(false);
      drag.finish(false);
      if (this.active === drag) this.abort(SIGNAL.CANCEL, REASON.RELAY_UNAVAILABLE);
      throw mapRelayError(error);
    }
  }

  /** 兜底：信号或中继卡住时，到点一定完成 start 的回包。 */
  private armFallback(drag: ActiveDrag, outcome: Promise<ChipDragOutcome>): void {
    const cancel = this.deps.schedule(() => {
      if (this.active === drag) this.abort(SIGNAL.CANCEL, REASON.TIMEOUT);
      drag.finish(false);
    }, CHIP_DRAG_OUTCOME_FALLBACK_MS);
    void outcome.then(cancel);
  }

  private async end(dragId: string, params: Record<string, unknown>): Promise<unknown> {
    const drag = this.active;
    // 晚到的 end（已被 release / Esc / 失焦 / 超时接走）：什么都不做。
    if (!drag || !this.isActive(dragId)) return SETTLED_ELSEWHERE;
    if (!(await drag.started) || this.active !== drag) return SETTLED_ELSEWHERE;
    this.stop();
    try {
      const result = insertedOf(await this.deps.relay(params));
      drag.finish(result.inserted);
      return result;
    } catch (error: unknown) {
      drag.finish(false);
      // 宿主那边会话已被别的路径结束（超时、被取代）：宿主已通知过主窗口，不报错。
      if (errorCode(error) === CHIP_DRAG_ERROR.SESSION_EXPIRED) return SETTLED_ELSEWHERE;
      // 宿主已结束会话；中继失败也只取消，不重试。
      this.sendSignal(dragId, SIGNAL.CANCEL, REASON.RELAY_UNAVAILABLE);
      throw mapRelayError(error);
    }
  }

  /** 窗口失焦：只在拖拽阶段取消。 */
  onBlur(): void {
    if (this.active) this.abort(SIGNAL.CANCEL, REASON.BLUR);
  }

  /** 壳页卸载 / 换实例。 */
  dispose(): void {
    if (this.active) this.abort(SIGNAL.CANCEL, REASON.UNMOUNT);
  }

  private tick(drag: ActiveDrag): void {
    if (this.active !== drag || drag.polling) return;
    drag.polling = true;
    this.deps
      .poll({ instance_id: this.instanceId, drag_id: drag.dragId })
      .then((frame) => {
        drag.polling = false;
        if (this.active === drag) this.onFrame(drag, frame);
      })
      .catch((error: unknown) => {
        drag.polling = false;
        if (this.active !== drag) return;
        // 宿主读不到光标、会话过期或对不上时已经通知过主窗口；这里只收尾。
        logger.warn(`${TAG} poll failed`, { code: errorCode(error) ?? String(error) });
        this.abort(SIGNAL.CANCEL, REASON.POINTER_UNAVAILABLE);
      });
  }

  private onFrame(drag: ActiveDrag, frame: PluginChipDragPollResult): void {
    this.deps.preview.moveTo(frame.over_self);
    if (frame.escape_down) {
      this.abort(SIGNAL.CANCEL, REASON.ESCAPE);
      return;
    }
    if (!frame.primary_down) {
      // start 带着用户手势，主键必然按着：现在松开了就交宿主落下（落点与真伪都由宿主判）。
      this.abort(SIGNAL.RELEASE, REASON.RELEASED);
      return;
    }
    drag.cancelTimer = this.deps.schedule(() => {
      drag.cancelTimer = null;
      this.tick(drag);
    }, CHIP_DRAG_POLL_INTERVAL_MS);
  }

  /** 停掉本地循环与预览，不通知宿主。 */
  private stop(): void {
    const drag = this.active;
    if (!drag) return;
    drag.cancelTimer?.();
    this.active = null;
    this.deps.preview.hide();
  }

  private abort(signal: PluginChipDragSignal, reason: string): void {
    const drag = this.active;
    this.stop();
    if (!drag) return;
    if (signal === SIGNAL.RELEASE) {
      this.release(drag, reason);
      return;
    }
    drag.finish(false);
    this.sendSignal(drag.dragId, signal, reason);
  }

  /**
   * 交宿主落下，等主窗口应答再完成 start 的回包。壳页里 release 与插件 end 至多一条到宿主，
   * 所以 `delivered: false`（宿主已因超时、被取代结束会话）和失败都算没放进去。
   */
  private release(drag: ActiveDrag, reason: string): void {
    const request: PluginChipDragSignalRequest = {
      instance_id: this.instanceId,
      drag_id: drag.dragId,
      signal: SIGNAL.RELEASE,
      reason,
    };
    this.deps
      .signal(request)
      .then((result) => drag.finish(result.delivered && result.inserted === true))
      .catch((error: unknown) => {
        logger.warn(`${TAG} release failed`, { code: errorCode(error) ?? String(error) });
        drag.finish(false);
      });
  }

  private sendSignal(dragId: string, signal: PluginChipDragSignal, reason: string): void {
    this.deps
      .signal({ instance_id: this.instanceId, drag_id: dragId, signal, reason })
      .catch((error: unknown) => {
        logger.warn(`${TAG} signal failed`, { signal, error: String(error) });
      });
  }
}
