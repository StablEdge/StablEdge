import { describe, expect, it } from "vitest";
import type { UserQuestionSpec } from "../../entities/chat/types";
import { INPUT_KIND_SHARE_CONFIRM } from "../../entities/chat/shareConfirmKind";
import { applyInputKindFields } from "./questionSpecKinds";

const blank = (): UserQuestionSpec => ({
  id: "q-1",
  question: "",
  options: [],
  allowMultiple: false,
});

describe("applyInputKindFields share_confirm", () => {
  it("marks the card kind and attaches the parsed share spec", () => {
    const spec = blank();
    applyInputKindFields(spec, {
      input_kind: INPUT_KIND_SHARE_CONFIRM,
      share: {
        recipients: ["张三", "李四"],
        content_scope: "last_turn",
        note: null,
        thread_id: "thread-1",
        source: { thread_id: "thread-1", scope: "last_turn", before_turn_id: "turn-a-9" },
      },
    });
    expect(spec.inputKind).toBe(INPUT_KIND_SHARE_CONFIRM);
    expect(spec.shareConfirm).toEqual({
      recipients: ["张三", "李四"],
      scope: "last_turn",
      note: "",
      threadId: "thread-1",
      beforeTurnId: "turn-a-9",
    });
  });

  it("still routes a malformed payload to the share card, which can only cancel it", () => {
    const spec = blank();
    applyInputKindFields(spec, { input_kind: INPUT_KIND_SHARE_CONFIRM });
    expect(spec.inputKind).toBe(INPUT_KIND_SHARE_CONFIRM);
    expect(spec.shareConfirm).toBeUndefined();
  });

  it("leaves ordinary questions untouched", () => {
    const spec = blank();
    applyInputKindFields(spec, { question: "选哪个" });
    expect(spec).toEqual(blank());
  });
});
