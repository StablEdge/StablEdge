/**
 * 发送的「送达 / 被拒」结算：每次发送只结算一次。
 *
 * 送达以 Host 登记了本轮流为准，而不是用户段写进 store：`agent_send_message` 可能在注册流槽时
 * 以 `AGENT_THREAD_STREAM_ACTIVE` 拒绝，提前确认会让来信 / 结论的认领被结算成已送达而丢失。
 * 确认点取最先到的一个：本流首帧、`agent_active_streams` 里出现本 `stream_id`、命令正常返回。
 */
import type { SendMessageOptions, SendRejectReason } from "../../entities/chat/segmentTypes";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { STREAM_REGISTRATION_POLL_ATTEMPTS, STREAM_REGISTRATION_POLL_MS } from "./sendConstants";

export interface SendConfirmation {
  /** 已结算（送达或被拒）。 */
  readonly settled: boolean;
  /** 调用方传了 `onRejected`：注册前失败可以软拒绝（撤回本地写入、交还调用方重投）。 */
  readonly canReject: boolean;
  confirm: () => void;
  /** `errorCode`：宿主命令报错时的错误码，原样交给 `onRejected`。 */
  reject: (reason?: SendRejectReason, errorCode?: string) => void;
}

/**
 * `userSegmentId` 是本轮用户段的 id，确认时原样交给 `onUserSegmentSaved`（问题表回答拿它记送达处）。
 */
export function createSendConfirmation(
  options: Pick<SendMessageOptions, "onUserSegmentSaved" | "onRejected">,
  userSegmentId: string,
): SendConfirmation {
  let settled = false;
  return {
    get settled() {
      return settled;
    },
    canReject: Boolean(options.onRejected),
    confirm: () => {
      if (settled) return;
      settled = true;
      options.onUserSegmentSaved?.(userSegmentId);
    },
    reject: (reason, errorCode) => {
      if (settled) return;
      settled = true;
      // 没有宿主错误码时保持单参回调（撞流 / 切账号等拒发原因不带码）。
      if (errorCode === undefined) options.onRejected?.(reason);
      else options.onRejected?.(reason, errorCode);
    },
  };
}

/**
 * 轮询 Host 活动流表，看到本 `streamId` 即确认。只在调用方等着确认时轮询；返回停止函数。
 * 查询失败当作「还没看到」，不影响首帧与命令返回这两条确认路径。
 */
export function watchStreamRegistration(
  streamId: string,
  confirmation: SendConfirmation,
  wanted: boolean,
): () => void {
  if (!wanted) return () => undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  const tick = async () => {
    if (stopped || confirmation.settled) return;
    attempts += 1;
    try {
      const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
      if (Array.isArray(streams) && streams.some((stream) => stream.stream_id === streamId)) {
        if (!stopped) confirmation.confirm();
        return;
      }
    } catch {
      // 求证失败不下结论，等下一次或首帧。
    }
    if (!stopped && attempts < STREAM_REGISTRATION_POLL_ATTEMPTS) {
      timer = setTimeout(() => void tick(), STREAM_REGISTRATION_POLL_MS);
    }
  };
  timer = setTimeout(() => void tick(), STREAM_REGISTRATION_POLL_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
