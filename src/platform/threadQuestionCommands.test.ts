import { describe, expect, it } from "vitest";
import type { ThreadQuestion } from "../generated/commands";
import {
  isMirrorQuestion,
  isThreadQuestionSourceKind,
  isThreadQuestionStatus,
  narrowBatchAnswerResult,
  narrowThreadQuestion,
  questionViaCardId,
  THREAD_QUESTION_BATCH_ITEM_CODE,
} from "./threadQuestionCommands";

const raw: ThreadQuestion = {
  id: "tq_1",
  master_thread_id: "m",
  no: 1,
  source_kind: "user",
  source_thread_id: "m",
  source_turn_id: "t",
  source_message_id: null,
  source_seq_no: null,
  source_turn_no: null,
  source_excerpt: null,
  source_title: null,
  title: "t",
  body: "b",
  options: [],
  answer_to_thread_id: "m",
  status: "pending",
  answer_text: null,
  answer_option: null,
  answered_at_ms: null,
  delivery_attempts: 0,
  delivery_error: null,
  delivered_at_ms: null,
  delivered_segment_id: null,
  void_by: null,
  void_reason: null,
  via_card_id: null,
  card_kind: null,
  revision: 1,
  created_at_ms: 1,
  updated_at_ms: 1,
};

describe("threadQuestionCommands guards", () => {
  it("accepts known values only", () => {
    for (const kind of ["user", "master_agent", "slave_agent", "agent_card", "agent_confirm"]) {
      expect(isThreadQuestionSourceKind(kind)).toBe(true);
    }
    expect(isThreadQuestionSourceKind("slave_card")).toBe(false);
    expect(isThreadQuestionSourceKind("robot")).toBe(false);
    expect(isThreadQuestionSourceKind(undefined)).toBe(false);
    expect(isThreadQuestionStatus("void")).toBe(true);
    expect(isThreadQuestionStatus("failed")).toBe(false);
    expect(isThreadQuestionStatus(1)).toBe(false);
  });

  it("narrows a host question or rejects unknown values", () => {
    expect(narrowThreadQuestion(raw)).toEqual(raw);
    expect(narrowThreadQuestion({ ...raw, status: "archived" })).toBeNull();
    expect(narrowThreadQuestion({ ...raw, source_kind: "robot" })).toBeNull();
  });

  it("keeps agent_card questions and reads the card id from via_card_id", () => {
    const card: ThreadQuestion = { ...raw, source_kind: "agent_card", via_card_id: "ask-1" };
    expect(narrowThreadQuestion(card)?.via_card_id).toBe("ask-1");
    expect(questionViaCardId(card)).toBe("ask-1");
    expect(questionViaCardId(raw)).toBeNull();
    expect(questionViaCardId({ ...raw, via_card_id: "" })).toBeNull();
  });

  it("tells card mirrors from ordinary questions", () => {
    expect(isMirrorQuestion(raw)).toBe(false);
    expect(isMirrorQuestion({ ...raw, card_kind: "" })).toBe(false);
    expect(isMirrorQuestion({ ...raw, source_kind: "agent_card" })).toBe(false);
    expect(isMirrorQuestion({ ...raw, source_kind: "agent_card", card_kind: "credential" })).toBe(
      true,
    );
    expect(isMirrorQuestion({ ...raw, source_kind: "agent_confirm" })).toBe(true);
    const confirm: ThreadQuestion = { ...raw, source_kind: "agent_confirm", card_kind: "confirm" };
    expect(narrowThreadQuestion(confirm)?.source_kind).toBe("agent_confirm");
  });

  it("narrows batch results in order and downgrades unknown questions to failures", () => {
    const narrowed = narrowBatchAnswerResult({
      results: [
        { id: "a", ok: true, question: raw, code: null, message: null },
        { id: "b", ok: false, question: null, code: "QUESTION_READ_ONLY", message: "ro" },
        { id: "c", ok: true, question: { ...raw, status: "weird" }, code: null, message: null },
      ],
    });
    expect(narrowed.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(narrowed[0]).toMatchObject({ ok: true, question: raw });
    expect(narrowed[1]).toMatchObject({
      ok: false,
      code: THREAD_QUESTION_BATCH_ITEM_CODE.READ_ONLY,
    });
    expect(narrowed[2]).toMatchObject({
      ok: false,
      question: null,
      code: THREAD_QUESTION_BATCH_ITEM_CODE.NOT_FOUND,
    });
  });
});
