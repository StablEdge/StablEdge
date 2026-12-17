/**
 * 轮中送达过、那一轮没回复的子代理提问，会在唤醒轮再交给模型一次（`delegate_background`
 * 重开未答提问，模型要看到它）。界面上只保留轮中那一条提示条：唤醒轮里与更早的轮中送达
 * 逐字相同的提问条目不再画。提问正文由 sidecar 在提问时生成一次（含 worker_id / question_id），
 * 重发逐字相同，据此识别；已回答的提问会被撤回、不会重发，不受影响。
 *
 * 只影响渲染：段与历史原样保留，下一轮模型照常看到唤醒轮全文。跨轮信息不进 RenderTurn
 * （增量构建只用单个 turn 的段重建），而是在渲染时按线程段列表算，按段数组引用缓存。
 */
import { midRoundDeliveryOf } from "../../../entities/chat/midRoundDelivery";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  isSubagentWakeText,
  parseSubagentWake,
  wakeEntryKey,
  type WakeStatus,
} from "../../background-subagents/subagentWakeText";

const QUESTION_STATUS: WakeStatus = "question";
const NO_REPEATS: readonly string[] = [];
/** 条目 key 是 JSON 串（换行已转义），可以用换行拼成一个串做 selector 返回值。 */
const KEY_SEPARATOR = "\n";

const questionKeysBySegment = new WeakMap<ChatSegment, readonly string[]>();
const repeatsBySegments = new WeakMap<readonly ChatSegment[], Map<string, string>>();

function questionKeys(segment: ChatSegment): readonly string[] {
  const cached = questionKeysBySegment.get(segment);
  if (cached) return cached;
  const keys = isSubagentWakeText(segment.content)
    ? parseSubagentWake(segment.content)
        .filter((entry) => entry.status === QUESTION_STATUS)
        .map(wakeEntryKey)
    : NO_REPEATS;
  questionKeysBySegment.set(segment, keys);
  return keys;
}

const isUserSegment = (segment: ChatSegment) =>
  segment.role === "user" && segment.segType === "user";

/** 段 id → 该段（唤醒轮）里已在更早轮中送达过的提问条目 key（拼成一个串）。 */
function repeatsOf(segments: readonly ChatSegment[]): Map<string, string> {
  const cached = repeatsBySegments.get(segments);
  if (cached) return cached;
  const firstMidRoundSeq = new Map<string, number>();
  for (const segment of segments) {
    if (!isUserSegment(segment) || !midRoundDeliveryOf(segment)) continue;
    for (const key of questionKeys(segment)) {
      const seen = firstMidRoundSeq.get(key);
      if (seen === undefined || segment.seqNo < seen) firstMidRoundSeq.set(key, segment.seqNo);
    }
  }
  const repeats = new Map<string, string>();
  if (firstMidRoundSeq.size > 0) {
    for (const segment of segments) {
      if (!isUserSegment(segment) || midRoundDeliveryOf(segment)) continue;
      const hidden = questionKeys(segment).filter(
        (key) => (firstMidRoundSeq.get(key) ?? segment.seqNo) < segment.seqNo,
      );
      if (hidden.length > 0) repeats.set(segment.id, hidden.join(KEY_SEPARATOR));
    }
  }
  repeatsBySegments.set(segments, repeats);
  return repeats;
}

/**
 * 某条唤醒轮用户段里要省略的提问条目 key，拼成一个串（没有时为空串）。返回原始串，
 * 流式写段时段数组每帧都换，结果不变就不会触发重渲染。
 */
export function repeatedWakeQuestionKeys(
  segments: readonly ChatSegment[] | undefined,
  segmentId: string | undefined,
): string {
  if (!segments || !segmentId) return "";
  return repeatsOf(segments).get(segmentId) ?? "";
}

export function splitWakeQuestionKeys(joined: string): ReadonlySet<string> {
  return new Set(joined ? joined.split(KEY_SEPARATOR) : NO_REPEATS);
}
