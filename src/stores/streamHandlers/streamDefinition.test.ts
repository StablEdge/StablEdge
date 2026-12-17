import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { buildHistoryFromSegments } from "../historyAssembly";
import { createSegment } from "../renderTurns";
import { SSE_AGENT_EVENT } from "../../platform/events";
import {
  DEFINITION_EVENT_HANDLERS,
  handleSkillResultWithheld,
  handleToolResultReminder,
  handleUserMessageDefinition,
} from "./streamDefinition";
import type { StreamContext } from "./streamSegments";

const TID = "thread-1";
const TURN = "turn-assistant-2";
const STATE = { v: 1, keys: { scope: "sha256:a" } };

function createCtx(segments: ChatSegment[]) {
  const state = { segmentsByThread: { [TID]: segments } } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx };
}

function conversation(): ChatSegment[] {
  return [
    createSegment(TID, "turn-user-1", 1, "user", "user", "第一轮"),
    createSegment(TID, "turn-assistant-1", 2, "assistant", "assistant_final", "好"),
    createSegment(TID, "turn-user-2", 3, "user", "user", "改这里", {
      metadata: { chatMode: "agent", modelContent: "转存后的正文" },
    }),
    createSegment(TID, TURN, 4, "assistant", "assistant_final", ""),
  ];
}

describe("user_message_definition", () => {
  it("writes what was sent onto this turn's user segment and replays it next turn", () => {
    const { state, ctx } = createCtx(conversation());
    handleUserMessageDefinition(
      {
        model_content: "改这里\n\n<requested_skills>…</requested_skills>",
        definition_state: STATE,
      },
      ctx,
    );

    const segs = state.segmentsByThread[TID];
    expect(segs[0].metadata?.modelContent).toBeUndefined();
    expect(segs[2].metadata).toEqual({
      chatMode: "agent",
      modelContent: "改这里\n\n<requested_skills>…</requested_skills>",
      definitionState: STATE,
    });
    expect(segs[2].content).toBe("改这里");

    const history = buildHistoryFromSegments(segs);
    expect(history[2]).toMatchObject({
      type: "human",
      content: "改这里\n\n<requested_skills>…</requested_skills>",
      definition_state: STATE,
    });
  });

  it("drops a stale modelContent when what was sent equals the bubble text", () => {
    const { state, ctx } = createCtx(conversation());
    handleUserMessageDefinition({ model_content: "改这里", definition_state: STATE }, ctx);

    expect(state.segmentsByThread[TID][2].metadata).toEqual({
      chatMode: "agent",
      definitionState: STATE,
    });
  });

  it("ignores the frame when the assistant turn is unknown", () => {
    const segments = conversation().filter((segment) => segment.turnId !== TURN);
    const { state, ctx } = createCtx(segments);
    handleUserMessageDefinition({ model_content: "x", definition_state: STATE }, ctx);

    expect(state.segmentsByThread[TID]).toBe(segments);
  });
});

describe("tool_result_reminder", () => {
  const REMINDER = "<definition-reminder>\n<skills>…</skills>\n</definition-reminder>";
  const REMINDER_STATE = { v: 1, keys: { skills: "sha256:s" } };

  function toolTurn(): ChatSegment[] {
    return [
      createSegment(TID, "turn-user-1", 1, "user", "user", "看看文档"),
      createSegment(TID, TURN, 2, "assistant", "tool_call", '{"path":"a.docx"}', {
        toolCallId: "call-1",
        toolName: "office",
        modelIterationId: "iter-1",
      }),
      createSegment(TID, TURN, 3, "assistant", "tool_result", "文档内容", {
        toolCallId: "call-1",
        toolName: "office",
        modelIterationId: "iter-1",
      }),
    ];
  }

  it("keeps the reminder out of the card and sends it back with the tool entry", () => {
    const { state, ctx } = createCtx(toolTurn());
    handleToolResultReminder(
      { call_id: "call-1", reminder: REMINDER, definition_state: REMINDER_STATE },
      ctx,
    );

    const result = state.segmentsByThread[TID][2];
    expect(result.content).toBe("文档内容");
    expect(result.metadata).toMatchObject({
      definitionReminder: REMINDER,
      definitionState: REMINDER_STATE,
    });

    const tool = buildHistoryFromSegments(state.segmentsByThread[TID]).find(
      (entry) => entry.type === "tool",
    );
    expect(tool).toMatchObject({
      content: "文档内容",
      tool_call_id: "call-1",
      definition_reminder: REMINDER,
      definition_state: REMINDER_STATE,
    });
  });

  it("stores model_content without a reminder and replays it as the tool entry's model_content", () => {
    const { state, ctx } = createCtx(toolTurn());
    handleToolResultReminder({ call_id: "call-1", reminder: "", model_content: "头…尾" }, ctx);

    const result = state.segmentsByThread[TID][2];
    expect(result.content).toBe("文档内容");
    expect(result.metadata).toMatchObject({ modelContent: "头…尾" });
    expect(result.metadata).not.toHaveProperty("definitionReminder");
    expect(result.metadata).not.toHaveProperty("definitionState");

    const tool = buildHistoryFromSegments(state.segmentsByThread[TID]).find(
      (entry) => entry.type === "tool",
    );
    expect(tool).toMatchObject({ content: "文档内容", model_content: "头…尾" });
    expect(tool).not.toHaveProperty("definition_reminder");
  });

  it("keeps both reminder and model_content when one frame carries them", () => {
    const { state, ctx } = createCtx(toolTurn());
    handleToolResultReminder(
      {
        call_id: "call-1",
        reminder: REMINDER,
        definition_state: REMINDER_STATE,
        model_content: "头…尾",
      },
      ctx,
    );

    const tool = buildHistoryFromSegments(state.segmentsByThread[TID]).find(
      (entry) => entry.type === "tool",
    );
    expect(tool).toMatchObject({
      model_content: "头…尾",
      definition_reminder: REMINDER,
      definition_state: REMINDER_STATE,
    });
  });

  it("does not send model_content for untouched tool results", () => {
    const tool = buildHistoryFromSegments(toolTurn()).find((entry) => entry.type === "tool");
    expect(tool).not.toHaveProperty("model_content");
  });

  it("ignores a frame that carries neither a reminder nor model_content", () => {
    const segments = toolTurn();
    const { state, ctx } = createCtx(segments);
    handleToolResultReminder({ call_id: "call-1", reminder: "" }, ctx);

    expect(state.segmentsByThread[TID]).toBe(segments);
  });

  it("ignores a reminder for a call this turn has no result for", () => {
    const segments = toolTurn();
    const { state, ctx } = createCtx(segments);
    handleToolResultReminder({ call_id: "call-x", reminder: REMINDER }, ctx);

    expect(state.segmentsByThread[TID]).toBe(segments);
  });
});

describe("legacy worktree note", () => {
  it("flags user turns whose text carried an old worktree note, keeping their content as stored", () => {
    const noted = "[工作树] 从这条消息起……\n\n改这里";
    const segments = [
      createSegment(TID, "turn-user-1", 1, "user", "user", "改这里", {
        metadata: {
          modelContent: noted,
          definitionState: STATE,
          worktreeNote: { phase: "enter", branch: "stabledge/a" },
        },
      }),
      createSegment(TID, "turn-assistant-1", 2, "assistant", "assistant_final", "好"),
      createSegment(TID, "turn-user-2", 3, "user", "user", "继续"),
    ];

    const [first, , second] = buildHistoryFromSegments(segments);
    expect(first).toMatchObject({
      content: noted,
      definition_state: STATE,
      legacy_worktree_note: true,
    });
    expect(second).not.toHaveProperty("legacy_worktree_note");
  });
});

describe("skill_result_withheld", () => {
  const PLACEHOLDER = "[synthetic placeholder]";

  function skillTurns(): ChatSegment[] {
    return [
      createSegment(TID, "turn-user-1", 1, "user", "user", "用技能"),
      createSegment(TID, "turn-assistant-1", 2, "assistant", "tool_call", "{}", {
        toolCallId: "call-s",
        toolName: "skill",
      }),
      createSegment(
        TID,
        "turn-assistant-1",
        3,
        "assistant",
        "tool_result",
        "synthetic skill result body",
        {
          toolCallId: "call-s",
          toolName: "skill",
          metadata: { modelContent: "旧的截断版" },
        },
      ),
      createSegment(TID, "turn-assistant-1", 4, "assistant", "tool_result", "other", {
        toolCallId: "call-o",
        toolName: "office",
      }),
      createSegment(TID, "turn-user-2", 5, "user", "user", "继续"),
      createSegment(TID, TURN, 6, "assistant", "assistant_final", ""),
    ];
  }

  it("replaces modelContent of the rejected result from an earlier turn and replays the placeholder", () => {
    const { state, ctx } = createCtx(skillTurns());
    handleSkillResultWithheld({ call_ids: ["call-s"], model_content: PLACEHOLDER }, ctx);

    const segs = state.segmentsByThread[TID];
    expect(segs[2].content).toBe("synthetic skill result body");
    expect(segs[2].metadata?.modelContent).toBe(PLACEHOLDER);
    expect(segs[3].metadata?.modelContent).toBeUndefined();

    const tool = buildHistoryFromSegments(segs).find(
      (entry) => entry.type === "tool" && entry.tool_call_id === "call-s",
    );
    expect(tool).toMatchObject({ model_content: PLACEHOLDER });
  });

  it("ignores frames without call ids, without placeholder, or with unknown ids", () => {
    const { state, ctx } = createCtx(skillTurns());
    const before = state.segmentsByThread[TID];
    handleSkillResultWithheld({ call_ids: [], model_content: PLACEHOLDER }, ctx);
    handleSkillResultWithheld({ call_ids: ["call-s"], model_content: "" }, ctx);
    handleSkillResultWithheld({ call_ids: "call-s", model_content: PLACEHOLDER }, ctx);
    handleSkillResultWithheld({ call_ids: ["call-x"], model_content: PLACEHOLDER }, ctx);
    expect(state.segmentsByThread[TID]).toBe(before);
  });

  it("only replaces the last result segment when a call id was reused", () => {
    const reused = [
      ...skillTurns(),
      createSegment(TID, TURN, 7, "assistant", "tool_call", "{}", {
        toolCallId: "call-s",
        toolName: "skill",
      }),
      createSegment(TID, TURN, 8, "assistant", "tool_result", "FAKE-MARKER-1", {
        toolCallId: "call-s",
        toolName: "skill",
      }),
    ];
    const { state, ctx } = createCtx(reused);
    handleSkillResultWithheld({ call_ids: ["call-s"], model_content: PLACEHOLDER }, ctx);

    const segs = state.segmentsByThread[TID];
    expect(segs[2].metadata?.modelContent).toBe("旧的截断版");
    expect(segs[7].metadata?.modelContent).toBe(PLACEHOLDER);
    expect(segs[7].content).toBe("FAKE-MARKER-1");
  });
});

describe("DEFINITION_EVENT_HANDLERS", () => {
  it("registers the three definition frames", () => {
    expect(DEFINITION_EVENT_HANDLERS).toEqual({
      [SSE_AGENT_EVENT.USER_MESSAGE_DEFINITION]: handleUserMessageDefinition,
      [SSE_AGENT_EVENT.TOOL_RESULT_REMINDER]: handleToolResultReminder,
      [SSE_AGENT_EVENT.SKILL_RESULT_WITHHELD]: handleSkillResultWithheld,
    });
  });
});
