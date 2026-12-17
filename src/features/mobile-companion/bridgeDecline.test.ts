import { describe, expect, it, vi } from "vitest";
import type { MobileNeed } from "./snapshot";

const answered = { segType: "ask_question", metadata: { questionId: "x", answer: "{}" } };
vi.mock("./bridgeView", () => ({ segmentsOf: () => [answered] }));
vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => ({ threads: [] }) } }));

const { PHONE_DECLINE_TEXT, declinePayload } = await import("./bridgeDecline");
const { closedResolution, declinedByPhone } = await import("./bridgeNeeds");

describe("declinePayload", () => {
  it("answers every question by its own input kind", () => {
    const payload = declinePayload({
      questions: [
        { id: "a", question: "选哪个", options: [{ label: "甲" }] },
        { id: "b", question: "账号", inputKind: "credential" },
        { id: "c", question: "密钥", inputKind: "secret_env" },
        { id: "d", question: "删除", inputKind: "secret_env_delete" },
        { id: "e", question: "授权", inputKind: "secret_env_token_grant" },
        { id: "f", question: "主机", inputKind: "secret_env_remote_grant" },
        { id: "g", question: "接入", inputKind: "plugin_activation" },
        { id: "h", question: "转发", inputKind: "share_confirm" },
        { question: "没 id" },
      ],
    });
    expect(JSON.parse(payload)).toEqual({
      answers: [
        { question_id: "a", selected: [], free_text: PHONE_DECLINE_TEXT },
        { question_id: "b", selected: ["credential_declined"], free_text: "" },
        { question_id: "c", selected: ["secret_env_declined"], free_text: "" },
        { question_id: "d", selected: ["secret_env_declined"], free_text: "" },
        { question_id: "e", selected: ["secret_env_declined"], free_text: "" },
        { question_id: "f", selected: ["secret_env_declined"], free_text: "" },
        { question_id: "g", selected: ["plugin_declined"], free_text: "" },
        { question_id: "h", selected: ["share_cancelled"], free_text: "" },
        { question_id: "q9", selected: [], free_text: PHONE_DECLINE_TEXT },
      ],
    });
  });

  it("reports a phone decline as declined once, then as answered", () => {
    const need = { id: "q:x", conversation_id: "t1" } as MobileNeed;
    declinedByPhone.add("q:x");
    expect(closedResolution(need, true)).toEqual({ resolution: "declined", by: "phone" });
    expect(closedResolution(need, false)).toEqual({ resolution: "answered", by: "desktop" });
  });

  it("falls back to q1 for a legacy single question", () => {
    expect(JSON.parse(declinePayload({ question: "旧格式" }))).toEqual({
      answers: [{ question_id: "q1", selected: [], free_text: PHONE_DECLINE_TEXT }],
    });
  });
});
