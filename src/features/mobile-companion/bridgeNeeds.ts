/** 待处理项（审批 / 提问 / 待确定）的查找与 `need.closed` 结果（docs/手机随行配对方案.md §6.2）。 */
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { isPastDeadline, type TimedNeed } from "./bridgeTimeout";
import { takeDecisionOutcome } from "./bridgeDecisions";
import type { WindowPushKind } from "./bridgePushKinds";
import { segmentsOf } from "./bridgeView";
import { parseNeedId, type MobileNeed } from "./snapshot";
import { ReportingSet } from "./hostActions";

/**
 * 手机上「拒绝回答」的提问：need.closed 时报 `declined` 而不是 `answered`。
 * 宿主投影时记成 `declined_by_phone` 动作交给宿主（见 `hostActions.ts`）。
 */
export const declinedByPhone = new ReportingSet("declined_by_phone");

/**
 * 上次推过的待处理项 → 这次的：新出现的 `need.opened`，内容变了的 `need.updated`（如限时字段，§6.17），
 * 消失的 `need.closed`。`byPhone` 取走手机处理过的记录。返回 [帧类型, 不含 cursor 的 body]。
 */
export function needFrames(
  previous: ReadonlyMap<string, MobileNeed>,
  next: readonly MobileNeed[],
  byPhone: (id: string) => boolean,
): Array<[WindowPushKind, Record<string, unknown>]> {
  const frames: Array<[WindowPushKind, Record<string, unknown>]> = [];
  const nextIds = new Set(next.map((need) => need.id));
  for (const need of next) {
    const before = previous.get(need.id);
    if (!before) frames.push(["need.opened", { need }]);
    else if (JSON.stringify(before) !== JSON.stringify(need))
      frames.push(["need.updated", { need }]);
  }
  for (const [id, need] of previous) {
    if (!nextIds.has(id)) {
      frames.push(["need.closed", { need_id: id, ...closedResolution(need, byPhone(id)) }]);
    }
  }
  return frames;
}

/** 在所有对话里找这个审批 / 提问所在的段。 */
export function findNeedSegment(
  kind: "approval" | "question",
  rawId: string,
): { thread: Thread; segment: ChatSegment } | null {
  for (const thread of useChatStore.getState().threads) {
    const segment = segmentsOf(thread.id)?.find((seg) =>
      kind === "approval"
        ? seg.segType === "tool_permission" && seg.metadata?.approvalId === rawId
        : seg.segType === "ask_question" && seg.metadata?.questionId === rawId,
    );
    if (segment) return { thread, segment };
  }
  return null;
}

function deadlineOf(need: MobileNeed): Pick<TimedNeed, "expires_at" | "untimed"> {
  const timed = need as Partial<TimedNeed>;
  return { expires_at: timed.expires_at ?? null, untimed: Boolean(timed.untimed) };
}

export function closedResolution(
  need: MobileNeed,
  byPhone: boolean,
): { resolution: string; by: string } {
  const parsed = parseNeedId(need.id);
  if (parsed?.kind === "decision") return decisionResolution(need.id, byPhone);
  const segment = segmentsOf(need.conversation_id)?.find((seg) =>
    parsed?.kind === "approval"
      ? seg.segType === "tool_permission" && seg.metadata?.approvalId === parsed.rawId
      : seg.segType === "ask_question" && seg.metadata?.questionId === parsed?.rawId,
  );
  const metadata = segment?.metadata ?? {};
  // 还在等（没有 status / answer）却过了截止时间：sidecar 已取消，桌面这一轮结束后才会标失效。
  const pending =
    parsed?.kind === "approval"
      ? (typeof metadata.status === "string" ? metadata.status : "pending") === "pending"
      : !metadata.answer;
  if (
    metadata.status === "expired" ||
    metadata.answerExpired ||
    (segment && pending && isPastDeadline(deadlineOf(need)))
  ) {
    return { resolution: "expired", by: "timeout" };
  }
  if (declinedByPhone.delete(need.id)) return { resolution: "declined", by: "phone" };
  const resolution =
    metadata.status === "approved"
      ? "allowed"
      : metadata.status === "denied"
        ? "rejected"
        : metadata.answer
          ? "answered"
          : "closed";
  return { resolution, by: byPhone ? "phone" : "desktop" };
}

/**
 * 待确定项离开待答：手机答的、或查到已回答 → `answered`；作废或查不到（在别处处理 / 取消）→ `closed`。
 * 永不报 `expired`：待确定不限时。
 */
function decisionResolution(needId: string, byPhone: boolean): { resolution: string; by: string } {
  const outcome = takeDecisionOutcome(needId);
  if (byPhone) return { resolution: "answered", by: "phone" };
  return { resolution: outcome === "answered" ? "answered" : "closed", by: "desktop" };
}
