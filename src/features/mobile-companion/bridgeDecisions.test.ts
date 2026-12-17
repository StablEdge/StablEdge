import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import type { ThreadQuestion, ThreadQuestionPendingItem } from "../../generated/commands";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const pending = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const answer = vi.hoisted(() => ({ fn: null as any }));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../issues/questions/pendingQuestionsStore", () => ({
  usePendingQuestionsStore: { getState: () => pending.state, subscribe: () => () => undefined },
}));
vi.mock("../chat/master-slave/question/questionStore", () => ({
  useQuestionStore: { getState: () => ({ answer: answer.fn }) },
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => ({ models: [], selectedModelKey: "m", modelByThread: {}, effortByModel: {} }),
    subscribe: () => () => undefined,
  },
  resolveThreadModelKey: () => "m",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));

import { closedResolution } from "./bridgeNeeds";
import { decisionAnswer, decisionNeed, decisionNeeds } from "./bridgeDecisions";
import { handleResolve, type ResolveContext } from "./bridgeResolve";
import { currentView } from "./bridgeView";
import { NEEDS_BYTE_BUDGET, jsonBytes, parseNeedId } from "./snapshot";

const question = (over: Partial<ThreadQuestion> = {}): ThreadQuestion => ({
  id: "tq_1",
  master_thread_id: "m1",
  no: 3,
  source_kind: "master_agent",
  source_thread_id: "s1",
  source_turn_id: "turn",
  source_message_id: null,
  source_seq_no: null,
  source_turn_no: null,
  source_excerpt: null,
  source_title: null,
  via_card_id: null,
  card_kind: null,
  title: "用哪个数据库？",
  body: "需要支持事务",
  options: ["Postgres", "SQLite"],
  answer_to_thread_id: "m1",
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
  revision: 7,
  created_at_ms: 1_000,
  updated_at_ms: 1_000,
  ...over,
});
const item = (over: Partial<ThreadQuestion> = {}): ThreadQuestionPendingItem => ({
  question: question(over),
  master_title: "主对话",
  source_thread_title: "子对话 A",
});

const thread = (id: string): Thread => ({ id, title: id, createdAt: 0, updatedAt: 1 });
const segment = (metadata: Record<string, unknown>, segType = "tool_permission"): ChatSegment => ({
  id: `seg-${String(metadata.approvalId ?? metadata.questionId)}`,
  threadId: "t1",
  turnId: "turn",
  seqNo: 1,
  createdAt: 1,
  role: "assistant",
  segType: segType as ChatSegment["segType"],
  content: "",
  metadata,
});

let ctx: ResolveContext;

beforeEach(() => {
  pending.state = { items: [item()], loaded: true, refresh: vi.fn(async () => undefined) };
  answer.fn = vi.fn(async () => true);
  chat.state = {
    threads: [thread("t1"), thread("m1")],
    segmentsByThread: { t1: [] as ChatSegment[] },
    renderPagesByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: {},
    submitToolApproval: vi.fn(),
    submitQuestionAnswer: vi.fn(),
  };
  ctx = { inflight: new Set(), resolvedByPhone: new Set(), scheduleFlush: vi.fn() };
});

describe("decision needs", () => {
  it("disguises a pending question as a single-question card", () => {
    expect(parseNeedId("d:tq_1")).toEqual({ kind: "decision", rawId: "tq_1" });
    expect(decisionNeed(item())).toEqual({
      id: "d:tq_1",
      kind: "question",
      conversation_id: "m1",
      conversation_title: "主对话",
      created_at: 1_000,
      title: "用哪个数据库？",
      questions: [
        {
          id: "q1",
          question: "用哪个数据库？\n\n需要支持事务",
          options: ["Postgres", "SQLite"],
          allow_multiple: false,
        },
      ],
      options: ["Postgres", "SQLite"],
      answerable: true,
      decision: { no: 3, source_title: "子对话 A" },
    });
  });

  it("caps the question text and never times out", () => {
    const need = decisionNeed(item({ body: "长".repeat(3000), options: [] }));
    expect(need?.questions?.[0].question.length).toBeLessThanOrEqual(1500);
    expect(need).not.toHaveProperty("timeout_category");
    expect(need).not.toHaveProperty("expires_at");
    expect(need).not.toHaveProperty("untimed");
    expect(decisionNeed(item({ status: "answered" }))).toBeNull();
  });

  it("skips an ask_user mirror while its card is still a live q: need", () => {
    const mirror = item({ id: "tq_2", source_kind: "agent_card", via_card_id: "card-9" });
    expect(decisionNeeds([mirror], new Set(["q:card-9"]))).toEqual([]);
    expect(decisionNeeds([mirror], new Set(["q:other"])).map((need) => need.id)).toEqual([
      "d:tq_2",
    ]);
  });

  it("never treats a read-only card mirror as a d: need", async () => {
    const confirm = item({ id: "tq_c", source_kind: "agent_confirm", card_kind: "confirm" });
    const login = item({ id: "tq_l", source_kind: "agent_card", card_kind: "login_state" });
    expect(decisionNeeds([confirm, login, item()], new Set()).map((need) => need.id)).toEqual([
      "d:tq_1",
    ]);
    pending.state.items = [confirm, login];
    expect(currentView().needs).toEqual([]);
    expect(
      await handleResolve({ need_id: "d:tq_c", decision: "answer", answer: "ok" }, ctx),
    ).toMatchObject({ ok: false, code: "need_already_resolved" });
    expect(answer.fn).not.toHaveBeenCalled();
  });

  it("maps phone answers to option + extra text", () => {
    const options = ["Postgres", "SQLite"];
    expect(decisionAnswer(options, { q1: ["SQLite", "因为简单", "SQLite"] })).toEqual({
      option: "SQLite",
      text: "因为简单\nSQLite",
    });
    expect(decisionAnswer(options, { q1: ["自由回答"] })).toEqual({
      option: null,
      text: "自由回答",
    });
    expect(decisionAnswer(options, "Postgres")).toEqual({ option: "Postgres", text: "" });
    expect(decisionAnswer(options, { q1: [" "] })).toBeNull();
    expect(decisionAnswer(options, {})).toBeNull();
  });
});

describe("need.resolve for d:", () => {
  it("answers through the question store with the current revision", async () => {
    const ack = await handleResolve(
      { need_id: "d:tq_1", decision: "answer", answer: { q1: ["Postgres", "要事务"] } },
      ctx,
    );
    expect(ack).toEqual({ ok: true });
    expect(answer.fn).toHaveBeenCalledWith(expect.objectContaining({ id: "tq_1", revision: 7 }), {
      option: "Postgres",
      text: "要事务",
    });
    expect(ctx.resolvedByPhone.has("d:tq_1")).toBe(true);
    expect(closedResolution(decisionNeed(item())!, true)).toEqual({
      resolution: "answered",
      by: "phone",
    });
  });

  it("rejects decline, empty answers and already-handled questions", async () => {
    expect(await handleResolve({ need_id: "d:tq_1", decision: "decline" }, ctx)).toMatchObject({
      ok: false,
      code: "unsupported",
    });
    expect(
      await handleResolve({ need_id: "d:tq_1", decision: "answer", answer: { q1: [] } }, ctx),
    ).toMatchObject({ ok: false, code: "bad_request" });
    expect(
      await handleResolve({ need_id: "d:tq_x", decision: "answer", answer: "Postgres" }, ctx),
    ).toMatchObject({ ok: false, code: "need_already_resolved" });
    expect(answer.fn).not.toHaveBeenCalled();
  });

  it("reports a conflict as already resolved after re-reading the table", async () => {
    answer.fn = vi.fn(async () => false);
    pending.state.refresh = vi.fn(async () => {
      pending.state.items = [];
    });
    const ack = await handleResolve(
      { need_id: "d:tq_1", decision: "answer", answer: "SQLite" },
      ctx,
    );
    expect(ack).toMatchObject({ ok: false, code: "need_already_resolved" });
    expect(ctx.resolvedByPhone.has("d:tq_1")).toBe(false);
  });

  it("closes as `closed` when the question left the table elsewhere", () => {
    expect(closedResolution(decisionNeed(item())!, false)).toEqual({
      resolution: "closed",
      by: "desktop",
    });
  });
});

describe("need.resolve for approvals that only allow rejecting", () => {
  const invalidInstall = segment({
    approvalId: "ap9",
    status: "pending",
    toolName: "mcp_install",
    kind: "ability_install",
    toolInput: { subject: "mcp" },
  });

  it("refuses allow but still rejects", async () => {
    chat.state.segmentsByThread.t1 = [invalidInstall];
    chat.state.submitToolApproval = vi.fn(async (_id: string, approved: boolean) => {
      chat.state.segmentsByThread.t1 = [
        {
          ...invalidInstall,
          metadata: { ...invalidInstall.metadata, status: approved ? "approved" : "denied" },
        },
      ];
    });
    expect(await handleResolve({ need_id: "a:ap9", decision: "allow" }, ctx)).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    expect(chat.state.submitToolApproval).not.toHaveBeenCalled();
    expect(await handleResolve({ need_id: "a:ap9", decision: "reject" }, ctx)).toEqual({
      ok: true,
    });
    expect(chat.state.submitToolApproval).toHaveBeenCalledWith(
      "ap9",
      false,
      "mcp_install",
      "once",
      "t1",
    );
  });
});

describe("currentView budget", () => {
  it("puts decisions after approvals/questions and counts what did not fit", () => {
    chat.state.segmentsByThread.t1 = [
      segment({
        approvalId: "ap1",
        status: "pending",
        toolName: "terminal",
        toolInput: { command: "ls" },
      }),
      segment({ questionId: "card-9", question: "继续吗？" }, "ask_question"),
    ];
    pending.state.items = [
      item({ id: "tq_mirror", source_kind: "agent_card", via_card_id: "card-9" }),
      ...Array.from({ length: 12 }, (_, i) => item({ id: `tq_${i}`, body: "详".repeat(1400) })),
    ];
    const view = currentView();
    const ids = view.needs.map((need) => need.id);
    expect(ids.slice(0, 2)).toEqual(["a:ap1", "q:card-9"]);
    expect(ids).not.toContain("d:tq_mirror");
    expect(ids.slice(2).every((id) => id.startsWith("d:"))).toBe(true);
    expect(view.needs_dropped).toBe(12 - (ids.length - 2));
    expect(view.needs_dropped).toBeGreaterThan(0);
    expect(jsonBytes(view.needs)).toBeLessThanOrEqual(NEEDS_BYTE_BUDGET);
    expect(view.conversations.map((conversation) => conversation.id)).toContain("m1");
  });
});
