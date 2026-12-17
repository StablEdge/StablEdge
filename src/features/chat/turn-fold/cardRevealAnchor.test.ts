// @vitest-environment jsdom
// 提醒条「查看」点了没反应（12-09）：提问卡、确认卡外层要有按段 id 的定位锚点，segmentRoots 能找到。
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { askQuestionPart, toolPermissionPart } from "../../../stores/renderTurnsMetaParts";
import { REVEAL_ANCHOR_ATTR } from "../../conversation-find/constants";
import { outermostSegmentRoots, segmentRoots } from "../../conversation-find/domTextRanges";
import { cardAnchorProps } from "./cardRevealAnchor";

function segment(id: string, segType: string, metadata: Record<string, unknown>): ChatSegment {
  return {
    id,
    threadId: "t1",
    turnId: "u1",
    seqNo: 7,
    createdAt: 1,
    role: "assistant",
    segType,
    content: "",
    metadata,
  } as unknown as ChatSegment;
}

describe("card reveal anchor", () => {
  it("anchors ask and permission cards on their segment id", () => {
    const ask = askQuestionPart(segment("seg-ask", "ask_question", { questionId: "q1" }));
    const perm = toolPermissionPart(segment("seg-perm", "tool_permission", { approvalId: "a" }));
    expect(cardAnchorProps(ask)).toEqual({ [REVEAL_ANCHOR_ATTR]: "seg-ask" });
    expect(cardAnchorProps(perm)).toEqual({ [REVEAL_ANCHOR_ATTR]: "seg-perm" });
    expect(cardAnchorProps({ type: "output", content: "x", seqNo: 1, segmentId: "s" })).toEqual({});
  });

  it("segmentRoots finds the card anchor, find roots stay text-only", () => {
    const scope = document.createElement("div");
    scope.innerHTML = `<div ${REVEAL_ANCHOR_ATTR}="seg-ask"><p>问题</p></div>`;
    expect(segmentRoots(scope, "seg-ask")).toHaveLength(1);
    expect(outermostSegmentRoots(scope)).toHaveLength(0);
  });
});
