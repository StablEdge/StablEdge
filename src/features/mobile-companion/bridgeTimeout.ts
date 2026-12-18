/**
 * 审批 / 提问卡片的限时（docs/手机随行配对方案.md §6.17）：need 上的 `timeout_category` / `expires_at` /
 * `untimed`，以及手机切「此类不限时」的 `card_timeout.set`。
 *
 * 截止时间：sidecar 只下发相对秒数（`timeout_seconds`，发卡那一刻算的），桌面卡片也是从收到起倒数，
 * 这里用段的 `createdAt`（收到事件时写入）+ 秒数。sidecar 一旦因为改成不限时撤掉了某张卡的截止时间
 * （`card_timeouts.release_untimed`），之后再改回限时也不会恢复，所以见过不限时的卡记在 `released` 里，
 * 一直给 null。
 */
import type { MobileAck } from "../../api/mobile";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { isCardTimeoutCategory, type CardTimeoutCategory } from "../../entities/chat/cardTimeouts";
import { approvalDeadlineAt } from "../../entities/chat/approvalDeadline";
import { approvalCategory } from "../chat/decision-card/approvalOverdue";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { needOf, type MobileNeed } from "./snapshot";
import { cardSegments } from "./cardSegments";

export type TimedNeed = MobileNeed & {
  timeout_category: string;
  /** Unix 毫秒；不限时或没有限时为 null。 */
  expires_at: number | null;
  untimed: boolean;
};

const released = new Set<string>();

/** 审批卡的类别推断与桌面判过期共用一份（`decision-card/approvalOverdue`）。 */
export { approvalCategory };

export function categoryOf(segment: ChatSegment): string {
  const metadata = segment.metadata ?? {};
  return segment.segType === "tool_permission"
    ? approvalCategory(metadata)
    : str(metadata.timeoutCategory) || "ask_user";
}

export function isUntimed(category: string): boolean {
  return (
    isCardTimeoutCategory(category) && useCardTimeoutStore.getState().untimed.includes(category)
  );
}

export function timedNeed(need: MobileNeed, segment: ChatSegment): TimedNeed {
  const category = categoryOf(segment);
  const untimed = isUntimed(category);
  if (untimed) released.add(need.id);
  const deadline = approvalDeadlineAt(segment.createdAt, segment.metadata?.timeoutSeconds);
  const expires = !untimed && !released.has(need.id) ? deadline : null;
  return { ...need, timeout_category: category, expires_at: expires, untimed };
}

/** 一条对话里待处理的审批 / 提问，带限时字段。 */
export function timedNeedsOf(
  thread: Pick<Thread, "id" | "title">,
  segments: readonly ChatSegment[] | undefined,
): TimedNeed[] {
  const needs: TimedNeed[] = [];
  const now = Date.now();
  for (const segment of cardSegments(segments)) {
    const need = needOf(segment, thread);
    if (!need) continue;
    const timed = timedNeed(need, segment);
    if (!isPastDeadline(timed, now)) needs.push(timed);
  }
  return needs;
}

/**
 * 截止时间过后多久算失效。sidecar 到点就取消了这张卡，但桌面要等这一轮（或子代理）结束才把它标成
 * answerExpired；这期间不能还当成待处理推给手机，否则手机上的卡一直停在 0:00。留 1 秒给 sidecar 的取消先到。
 */
export const EXPIRY_GRACE_MS = 1000;

/** 过了截止时间（加余量）的卡：sidecar 已经取消，桌面只是还没标失效。 */
export function isPastDeadline(
  need: Pick<TimedNeed, "expires_at" | "untimed">,
  now = Date.now(),
): boolean {
  return !need.untimed && need.expires_at != null && now >= need.expires_at + EXPIRY_GRACE_MS;
}

/**
 * 还没过期的卡里最早的那个失效时刻；没有就 null。到点要再推一次，让手机收到 need.closed(expired)。
 * 待确定项（`d:`）不带限时字段，按不限时跳过。
 */
export function nextDeadline(
  needs: ReadonlyArray<MobileNeed | TimedNeed>,
  now = Date.now(),
): number | null {
  let next: number | null = null;
  for (const item of needs) {
    const need = item as Partial<TimedNeed>;
    if (need.untimed || need.expires_at == null) continue;
    const at = need.expires_at + EXPIRY_GRACE_MS;
    if (at > now && (next == null || at < next)) next = at;
  }
  return next;
}

/** 已经不在待处理里的卡片不用再记。 */
export function pruneReleased(live: ReadonlySet<string>): void {
  for (const id of released) if (!live.has(id)) released.delete(id);
}

/** `card_timeout.set { category, untimed }`：与点卡片底部「此类不限时」开关相同。 */
export async function handleCardTimeoutSet(body: Body): Promise<MobileAck> {
  const category = body.category;
  if (!isCardTimeoutCategory(category) || typeof body.untimed !== "boolean") {
    return fail(ACK.BAD_REQUEST, "unknown category");
  }
  try {
    await useCardTimeoutStore.getState().toggle(category as CardTimeoutCategory, body.untimed);
  } catch {
    return fail(ACK.INTERNAL, "could not save the setting");
  }
  return { ok: true };
}

export function resetTimeoutForTest(): void {
  released.clear();
}
