/**
 * 本轮结论判定：读与 Rust `recall/final_reply_tests.rs` 共用的夹具
 * `protocol/recall-v1/final-reply-vectors.json`，两边规则不许漂移。
 */
import { describe, expect, it } from "vitest";
import vectors from "../../../protocol/recall-v1/final-reply-vectors.json";
import {
  finalReplyTextOfTurn,
  isInterimAssistantText,
  turnFinalReplyText,
  turnSegmentsOf,
  type FinalReplySegment,
} from "./finalReply";
import { streamRootTurnId } from "./userSteer";

interface VectorSegment extends FinalReplySegment {
  id: string;
}

interface VectorCase {
  name: string;
  root_turn_id: string;
  segments: VectorSegment[];
  interim_ids: string[];
  final_text: string;
}

const CASES = (vectors as unknown as { cases: VectorCase[] }).cases;

describe("final-reply-vectors", () => {
  it("覆盖止血版要求的全部场景", () => {
    const names = CASES.map((c) => c.name);
    for (const prefix of ["a_", "b_", "c_", "d_", "e_", "f_"]) {
      expect(names.some((name) => name.startsWith(prefix))).toBe(true);
    }
  });

  it.each(CASES.map((c) => [c.name, c] as const))("%s：进度段判定", (_name, vector) => {
    const interim = vector.segments
      .filter((segment) =>
        isInterimAssistantText(
          segment,
          turnSegmentsOf(vector.segments, streamRootTurnId(segment.turnId)),
        ),
      )
      .map((segment) => segment.id);
    expect(interim).toEqual(vector.interim_ids);
  });

  it.each(CASES.map((c) => [c.name, c] as const))("%s：本轮结论文本", (_name, vector) => {
    expect(finalReplyTextOfTurn(vector.segments, vector.root_turn_id)).toBe(vector.final_text);
    const turn = turnSegmentsOf(vector.segments, vector.root_turn_id);
    expect(turnFinalReplyText(turn)).toBe(vector.final_text);
  });
});

describe("边界", () => {
  it("非正文段与空正文永远不是进度段", () => {
    const call: FinalReplySegment = { segType: "tool_call", content: "{}", modelIterationId: "i" };
    const empty: FinalReplySegment = {
      segType: "assistant_final",
      content: " ",
      modelIterationId: "i",
    };
    expect(isInterimAssistantText(call, [call])).toBe(false);
    expect(isInterimAssistantText(empty, [empty, call])).toBe(false);
  });

  it("本轮没有任何正文时结论为空串", () => {
    expect(turnFinalReplyText([])).toBe("");
    expect(finalReplyTextOfTurn([], "turn-x")).toBe("");
  });
});
