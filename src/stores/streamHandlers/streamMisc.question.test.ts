import { describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { handleAskUserQuestion } from "./streamMisc";
import type { StreamContext } from "./streamSegments";

const streamNotificationState = vi.hoisted(() => ({
  notifyPendingQuestion: vi.fn(),
}));

vi.mock("./streamNotifications", () => streamNotificationState);

function createCtx() {
  const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-1",
    get: () => state,
    set: (updater) => {
      Object.assign(state, typeof updater === "function" ? updater(state) : updater);
    },
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

describe("handleAskUserQuestion", () => {
  it("stores every question and its own selection mode", () => {
    const { state, ctx } = createCtx();
    handleAskUserQuestion(
      {
        question_id: "batch-1",
        questions: [
          {
            id: "style",
            question: "选择风格",
            options: [{ label: "简洁" }, { label: "详细" }],
            allow_multiple: true,
          },
          {
            id: "note",
            question: "补充要求",
            options: [],
            allow_multiple: false,
          },
        ],
      },
      ctx,
    );

    const segment = state.segmentsByThread["thread-1"][0];
    expect(segment.segType).toBe("ask_question");
    expect(segment.metadata?.questionId).toBe("batch-1");
    expect(segment.metadata?.questions).toEqual([
      {
        id: "style",
        question: "选择风格",
        options: [{ label: "简洁" }, { label: "详细" }],
        allowMultiple: true,
      },
      {
        id: "note",
        question: "补充要求",
        options: [],
        allowMultiple: false,
      },
    ]);
    expect(streamNotificationState.notifyPendingQuestion).toHaveBeenCalledWith(
      "thread-1",
      "batch-1",
      "选择风格",
    );
  });

  it("maps the SSH host grant card with profile id and host", () => {
    const { state, ctx } = createCtx();
    handleAskUserQuestion(
      {
        question_id: "batch-2",
        questions: [
          {
            id: "secret_env_remote_grant",
            question: "允许把密钥 API_KEY 送到 SSH 主机？",
            options: [],
            allow_multiple: false,
            input_kind: "secret_env_remote_grant",
            names: ["API_KEY"],
            profile_id: "p-1",
            host: "deploy@10.0.0.5:22",
            thread_id: "thread-1",
          },
        ],
      },
      ctx,
    );

    const segment = state.segmentsByThread["thread-1"][0];
    expect(segment.metadata?.questions).toEqual([
      expect.objectContaining({
        inputKind: "secret_env_remote_grant",
        names: ["API_KEY"],
        profileId: "p-1",
        host: "deploy@10.0.0.5:22",
        threadId: "thread-1",
      }),
    ]);
  });

  it("Q-84：录入卡带上 agent 建议的组名，没给时为空串", () => {
    const { state, ctx } = createCtx();
    const card = (id: string, extra: Record<string, unknown>) => ({
      id,
      question: "请录入 OSS_ID / OSS_SECRET：上传",
      options: [],
      allow_multiple: false,
      input_kind: "secret_env",
      names: ["OSS_ID", "OSS_SECRET"],
      existing: ["OSS_SECRET"],
      description: "上传",
      ...extra,
    });
    handleAskUserQuestion(
      { question_id: "batch-3", questions: [card("a", { group: "OSS" }), card("b", {})] },
      ctx,
    );

    const segment = state.segmentsByThread["thread-1"][0];
    expect(segment.metadata?.questions).toEqual([
      expect.objectContaining({
        names: ["OSS_ID", "OSS_SECRET"],
        existing: ["OSS_SECRET"],
        group: "OSS",
      }),
      expect.objectContaining({ group: "" }),
    ]);
  });
});
