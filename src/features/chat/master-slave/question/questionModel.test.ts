import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";
import {
  QUESTION_ANSWER_BLOCK_SEPARATOR,
  QUESTION_DELIVERY_MAX_ATTEMPTS,
  QUESTION_EXCERPT_MAX_CHARS,
  QUESTION_FILTER,
  QUESTION_NO_PREFIX,
} from "./constants";
import {
  answerContent,
  canSubmitAnswer,
  composeAnswerBody,
  countByFilter,
  displayState,
  filterQuestions,
  parseOptions,
  pickQuestionSource,
  toAnswerRef,
} from "./questionModel";
import { makeQuestion } from "./questionTestFixtures";

function seg(patch: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s",
    threadId: "m",
    turnId: "t",
    seqNo: 0,
    createdAt: 1,
    role: "user",
    segType: "user",
    content: "",
    ...patch,
  };
}

describe("questionModel", () => {
  it("composes the answer body as `Q-n：answer`, option first, blank line between", () => {
    const body = composeAnswerBody([
      makeQuestion({ no: 6, answer_option: "同时发", answer_text: "证书下周续" }),
      makeQuestion({ no: 7, answer_text: "先备份" }),
    ]);
    expect(body).toBe(
      `${QUESTION_NO_PREFIX}6：同时发\n证书下周续${QUESTION_ANSWER_BLOCK_SEPARATOR}${QUESTION_NO_PREFIX}7：先备份`,
    );
  });

  it("requires an option or text before submitting", () => {
    expect(canSubmitAnswer(null, "  ")).toBe(false);
    expect(canSubmitAnswer("A", "")).toBe(true);
    expect(answerContent(null, " 说明 ")).toBe("说明");
  });

  it("builds a QuestionAnswerRef from a question", () => {
    expect(toAnswerRef(makeQuestion({ no: 4, source_turn_no: 9 }))).toEqual({
      id: "tq_1",
      no: `${QUESTION_NO_PREFIX}4`,
      from: "user",
      source_thread_id: "m",
      source_turn_id: "turn-assistant-1",
      turn_no: 9,
      text: "要不要备份\n迁移前是否先 pg_dump",
    });
    expect(toAnswerRef(makeQuestion({ source_turn_no: null }))).not.toHaveProperty("turn_no");
  });

  it("treats answered questions at the attempt limit as delivery failed", () => {
    const failed = makeQuestion({
      status: "answered",
      delivery_attempts: QUESTION_DELIVERY_MAX_ATTEMPTS,
    });
    const waiting = makeQuestion({ id: "b", status: "answered", delivery_attempts: 1 });
    expect(displayState(failed)).toBe(QUESTION_FILTER.FAILED);
    expect(displayState(waiting)).toBe("answered");
    expect(filterQuestions([failed, waiting], QUESTION_FILTER.FAILED)).toEqual([failed]);
    const counts = countByFilter([failed, waiting, makeQuestion({ id: "c" })]);
    expect(counts).toMatchObject({ pending: 1, answered: 2, failed: 1, all: 3 });
  });

  it("picks the last assistant turn as the source, falling back to the last user turn", () => {
    const segments = [
      seg({ id: "u1", turnId: "tu", seqNo: 1, content: "问" }),
      seg({ id: "a1", turnId: "ta", seqNo: 2, role: "assistant", segType: "assistant_final" }),
      seg({ id: "a0", turnId: "ta", seqNo: 1.5, role: "assistant", content: "  长  文 " }),
    ];
    expect(pickQuestionSource(segments)).toEqual({
      sourceTurnId: "ta",
      sourceMessageId: "a1",
      sourceSeqNo: 2,
      sourceExcerpt: "长 文",
    });
    expect(pickQuestionSource(segments.slice(0, 1))).toMatchObject({
      sourceTurnId: "tu",
      sourceMessageId: "u1",
    });
    expect(pickQuestionSource([])).toEqual({ sourceTurnId: "" });
  });

  it("clips the excerpt to the host limit", () => {
    const long = "字".repeat(QUESTION_EXCERPT_MAX_CHARS + 10);
    const source = pickQuestionSource([seg({ content: long })]);
    expect(source.sourceExcerpt).toHaveLength(QUESTION_EXCERPT_MAX_CHARS);
  });

  it("parses options one per line, deduped and capped", () => {
    expect(parseOptions("A\n\n B \nA\nC", 2)).toEqual(["A", "B"]);
  });
});
