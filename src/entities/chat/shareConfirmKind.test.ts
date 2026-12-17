import { describe, expect, it } from "vitest";
import { MOBILE_HIDDEN_INPUT_KINDS } from "./secretInputKinds";
import {
  INPUT_KIND_SHARE_CONFIRM,
  SHARE_CONFIRM_MARKER,
  parseShareConfirm,
  shareConfirmAnswer,
} from "./shareConfirmKind";

/** 与 sidecar `share_tool.build_card_payload` 同形。 */
function sidecarQuestion(share: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "q-1",
    question: "转发给 张三？",
    options: [],
    allow_multiple: false,
    input_kind: INPUT_KIND_SHARE_CONFIRM,
    share,
  };
}

const LAST_TURN_SHARE = {
  recipients: ["张三", " ", "李四"],
  content_scope: "last_turn",
  note: "看下第 3 点",
  via: "agent_card",
  origin: "agent",
  reply_mode: "group",
  thread_id: "thread-1",
  source: { thread_id: "thread-1", scope: "last_turn", before_turn_id: "turn-a-9" },
};

describe("parseShareConfirm", () => {
  it("reads recipients, scope, note and the last-turn anchor", () => {
    expect(parseShareConfirm(sidecarQuestion(LAST_TURN_SHARE))).toEqual({
      recipients: ["张三", "李四"],
      scope: "last_turn",
      note: "看下第 3 点",
      threadId: "thread-1",
      beforeTurnId: "turn-a-9",
    });
  });

  it("has no anchor for other scopes and tolerates a null note", () => {
    const parsed = parseShareConfirm(
      sidecarQuestion({
        recipients: ["张三"],
        content_scope: "summary",
        note: null,
        thread_id: "thread-1",
        source: { thread_id: "thread-1", scope: "summary" },
      }),
    );
    expect(parsed).toMatchObject({ scope: "summary", note: "", beforeTurnId: null });
  });

  it("rejects a missing share payload or an unknown scope", () => {
    expect(parseShareConfirm({ input_kind: INPUT_KIND_SHARE_CONFIRM })).toBeNull();
    expect(
      parseShareConfirm(sidecarQuestion({ ...LAST_TURN_SHARE, content_scope: "everything" })),
    ).toBeNull();
  });
});

describe("share confirm answers", () => {
  it("answers with the marker only, receipt in free_text", () => {
    expect(JSON.parse(shareConfirmAnswer("q-1", SHARE_CONFIRM_MARKER.SENT, "Delivered"))).toEqual({
      answers: [{ question_id: "q-1", selected: ["share_sent"], free_text: "Delivered" }],
    });
    expect(JSON.parse(shareConfirmAnswer("q-1", SHARE_CONFIRM_MARKER.CANCELLED))).toEqual({
      answers: [{ question_id: "q-1", selected: ["share_cancelled"], free_text: "" }],
    });
  });

  it("is hidden on the phone (desktop must review recipients and redaction)", () => {
    expect(MOBILE_HIDDEN_INPUT_KINDS.has(INPUT_KIND_SHARE_CONFIRM)).toBe(true);
  });
});
