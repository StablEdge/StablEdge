/**
 * 定时轮运行摘要只取本轮结论：工具调用前的进度话（同一迭代有 tool_call 的正文段）不进摘要，
 * 有没有审批卡结果一样；中止后没有结论时退回最后一段非空正文。
 */
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { createSegment } from "../../stores/renderTurns";
import { RUN_OUTCOME } from "./constants";
import { settlementOfTurn } from "./runOutcome";

const TID = "t1";
const TURN = "a1";

function seg(
  seqNo: number,
  segType: ChatSegment["segType"],
  content: string,
  extra: Partial<ChatSegment> = {},
): ChatSegment {
  const role = segType === "user" ? "user" : "assistant";
  const turnId = segType === "user" ? "u1" : TURN;
  return { ...createSegment(TID, turnId, seqNo, role, segType, content), ...extra };
}

function toolTurn(withApproval: boolean): ChatSegment[] {
  return [
    seg(1, "user", "每天 9 点把界面切成英文"),
    seg(2, "assistant_final", "Now toggle to English.", { modelIterationId: "it1" }),
    ...(withApproval
      ? [seg(3, "tool_permission", "", { metadata: { approvalId: "ap-1", status: "approved" } })]
      : []),
    seg(4, "tool_call", "{}", { modelIterationId: "it1", toolCallId: "c1" }),
    seg(5, "tool_result", "ok", { modelIterationId: "it1", toolCallId: "c1" }),
    seg(6, "assistant_final", "完成", { modelIterationId: "it2" }),
  ];
}

function settle(segments: ChatSegment[]) {
  return settlementOfTurn({
    segments,
    rootTurnId: TURN,
    streamId: "s1",
    errorNotice: undefined,
    cancelled: false,
  });
}

describe("定时轮摘要只取本轮结论", () => {
  it.each([false, true])("进度话不进摘要（有审批卡：%s）", (withApproval) => {
    expect(settle(toolTurn(withApproval))).toEqual({
      outcome: RUN_OUTCOME.SUCCEEDED,
      summary: "完成",
    });
  });

  it("没有结论（中止在工具调用后）：退回最后一段非空正文", () => {
    const segments = toolTurn(false).filter((segment) => segment.content !== "完成");
    expect(settle(segments).summary).toBe("Now toggle to English.");
  });

  it("没有工具调用的单段回复原样作摘要", () => {
    const segments = [seg(1, "user", "早"), seg(2, "assistant_final", "早上好")];
    expect(settle(segments).summary).toBe("早上好");
  });

  it("本轮没有正文：摘要为 null", () => {
    expect(settle([seg(1, "user", "早")]).summary).toBeNull();
  });
});
