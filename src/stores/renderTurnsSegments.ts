import type { ChatSegment, SegmentRole, SegmentType } from "../entities/chat/types";

export function sortSegments(segments: ChatSegment[]): ChatSegment[] {
  return [...segments].sort((a, b) => {
    if (a.seqNo !== b.seqNo) return a.seqNo - b.seqNo;
    return a.createdAt - b.createdAt;
  });
}

export function getNextSeqNo(segments: ChatSegment[]): number {
  return segments.reduce((max, segment) => Math.max(max, segment.seqNo), 0) + 1;
}

export function createSegment(
  threadId: string,
  turnId: string,
  seqNo: number,
  role: SegmentRole,
  segType: SegmentType,
  content: string,
  extra: Partial<ChatSegment> = {},
): ChatSegment {
  return {
    id: `seg-${threadId}-${seqNo}`,
    threadId,
    turnId,
    seqNo,
    createdAt: Date.now(),
    role,
    segType,
    content,
    ...extra,
  };
}

export function getToolCallSegmentId(segment: ChatSegment): string {
  return segment.toolCallId ?? `${segment.turnId}:${segment.seqNo}`;
}
