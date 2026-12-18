/** 只缓存审批和提问的位置。截止时间、标题、推送内容仍每次用最新状态计算。 */
import type { ChatSegment } from "../../entities/chat/types";
import { cardVersion } from "../../stores/segmentFacts";

type Segments = readonly ChatSegment[];
const positions = new WeakMap<object, number[]>();

export function cardPositions(segments: Segments): readonly number[] {
  const version = cardVersion(segments);
  const cached = positions.get(version);
  if (cached) return cached;
  const result: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const type = segments[i].segType;
    if (type === "tool_permission" || type === "ask_question") result.push(i);
  }
  positions.set(version, result);
  return result;
}

export function cardSegments(segments?: Segments): ChatSegment[] {
  if (!segments?.length) return [];
  return cardPositions(segments).map((index) => segments[index]);
}
