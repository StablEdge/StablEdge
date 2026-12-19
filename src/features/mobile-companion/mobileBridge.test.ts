import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import type { JsonValue } from "../../generated/commands";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const pushed = vi.hoisted(() => [] as Array<{ deviceId: string | null; kind: string; body: any }>);

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
const model = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  listeners: new Set<(state: Record<string, any>) => void>(),
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => model.state,
    subscribe: (listener: (state: Record<string, any>) => void) => {
      model.listeners.add(listener);
      return () => model.listeners.delete(listener);
    },
  },
  resolveThreadModelKey: (
    state: { modelByThread: Record<string, string>; selectedModelKey: string },
    threadId: string | null,
  ) => (threadId && state.modelByThread[threadId]) || state.selectedModelKey,
  resolveThreadThinking: () => true,
  resolveModelEffort: (
    models: Array<{ key: string; defaultThinkingEffortId?: string }>,
    key: string,
    efforts: Record<string, string>,
  ) => efforts[key] ?? models.find((m) => m.key === key)?.defaultThinkingEffortId ?? null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({ state: { workspaces: [{ uuid: "w1", name: "Proj" }] } }),
  },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
const invoked = vi.hoisted(() => [] as Array<{ cmd: string; args: any }>);
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: { originalName: string }) => {
    invoked.push({ cmd, args });
    return {
      id: `tf-${args.originalName}`,
      stored_path: `/conv/t1/in/${args.originalName}`,
      stored_name: args.originalName,
      is_image: args.originalName.endsWith(".png"),
      thumbnail_data_url: null,
    };
  }),
}));
const forkBlock = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../../stores/chatActions/threadForkAction", () => ({
  threadForkBlocker: () => forkBlock.value,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async (deviceId: string | null, kind: string, body: unknown) => {
    pushed.push({ deviceId, kind, body });
    return 1;
  },
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));

import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";

const thread = (id: string): Thread => ({ id, title: id, createdAt: 0, updatedAt: 1 });
const approval = (status = "pending"): ChatSegment => ({
  id: "seg-ap",
  threadId: "t1",
  turnId: "turn",
  seqNo: 1,
  createdAt: 1,
  role: "assistant",
  segType: "tool_permission",
  content: "",
  metadata: { approvalId: "ap1", toolName: "terminal", toolInput: { command: "ls" }, status },
});
const secretQuestion = (): ChatSegment => ({
  ...approval(),
  id: "seg-q",
  segType: "ask_question",
  metadata: {
    questionId: "q1",
    questions: [{ id: "c", question: "Password", options: [], inputKind: "credential" }],
  },
});

const inbound = (type: string, body: Record<string, unknown>) =>
  handleInbound({ device_id: "dev1", frame_id: `f-${type}`, type, body: body as JsonValue });

beforeEach(() => {
  pushed.length = 0;
  resetMobileBridgeForTest();
  model.state = {
    models: [
      { key: "model-a", label: "A", displayName: "Model A" },
      {
        key: "claude-x",
        label: "X",
        displayName: "Claude X",
        brand: { id: "claude", name: "Claude" },
        defaultThinkingEffortId: "medium",
        thinkingEfforts: [
          { id: "high", display_name: "高" },
          { id: "medium", display_name: "中" },
        ],
      },
      { key: "vip-1", label: "V", displayName: "VIP", accessScope: "dedicated" },
    ],
    selectedModelKey: "model-a",
    modelByThread: {},
    effortByModel: {},
    setThreadModel: vi.fn((threadId: string, key: string) => {
      model.state.modelByThread = { ...model.state.modelByThread, [threadId]: key };
    }),
    selectThreadModelEffort: vi.fn((threadId: string, key: string, effort: string) => {
      model.state.modelByThread = { ...model.state.modelByThread, [threadId]: key };
      model.state.effortByModel = { ...model.state.effortByModel, [key]: effort };
    }),
  };
  const segmentsByThread: Record<string, ChatSegment[]> = { t1: [approval(), secretQuestion()] };
  chat.state = {
    threads: [thread("t1")],
    segmentsByThread,
    renderPagesByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: { t1: "plan" } as Record<string, string>,
    setThreadMode: vi.fn(async (threadId: string, mode: string) => {
      chat.state.modeByThread = { ...chat.state.modeByThread, [threadId]: mode };
      return true;
    }),
    sendMessage: vi.fn((options: { onUserSegmentSaved?: () => void }) => {
      options.onUserSegmentSaved?.();
    }),
    createThread: vi.fn((workspace: string | null) => {
      chat.state.threads = [
        ...chat.state.threads,
        { ...thread("t-new"), workspaceUuid: workspace },
      ];
      return "t-new";
    }),
    submitToolApproval: vi.fn(async (approvalId: string, approved: boolean) => {
      segmentsByThread.t1 = segmentsByThread.t1.map((seg) =>
        seg.metadata?.approvalId === approvalId
          ? { ...seg, metadata: { ...seg.metadata, status: approved ? "approved" : "denied" } }
          : seg,
      );
    }),
    submitQuestionAnswer: vi.fn(),
    stopStreaming: vi.fn(),
    ensureThreadHydrated: vi.fn(async () => undefined),
  };
});

describe("message.send", () => {
  it("sends in the conversation's current desktop mode and dedupes retries", async () => {
    const first = await inbound("message.send", {
      client_msg_id: "c1",
      conversation_id: "t1",
      text: " hi ",
    });
    expect(first).toEqual({ ok: true, body: { conversation_id: "t1" } });
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
    expect(chat.state.sendMessage.mock.calls[0][0]).toMatchObject({
      threadId: "t1",
      content: "hi",
      chatMode: "plan",
      modelKey: "model-a",
    });
    const retry = await inbound("message.send", {
      client_msg_id: "c1",
      conversation_id: "t1",
      text: "hi",
    });
    expect(retry).toEqual(first);
    expect(chat.state.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("creates a conversation in the target project, and refuses unknown projects", async () => {
    expect(
      await inbound("message.send", {
        client_msg_id: "c2",
        target: { project_id: "nope" },
        text: "x",
      }),
    ).toMatchObject({ ok: false, code: "not_found" });
    const created = await inbound("message.send", {
      client_msg_id: "c3",
      target: { project_id: "w1" },
      text: "x",
    });
    expect(chat.state.createThread).toHaveBeenCalledWith("w1");
    expect(created).toEqual({ ok: true, body: { conversation_id: "t-new" } });
  });
});

describe("message.send attachments", () => {
  it("copies phone files into the conversation like desktop attachments", async () => {
    invoked.length = 0;
    const ack = await inbound("message.send", {
      conversation_id: "t1",
      client_msg_id: "c-att",
      text: "看看",
      attachments: [
        { file_id: "mf-1", name: "a.png", mime: "image/png", size: 3, path: "/inbox/mf-1/a.png" },
        {
          file_id: "mf-2",
          name: "b.pdf",
          mime: "application/pdf",
          size: 3,
          path: "/inbox/mf-2/b.pdf",
        },
      ],
    });
    expect(ack.ok).toBe(true);
    const paths = invoked
      .filter((call) => !call.cmd.startsWith("mobile_secret_")) // 密钥卡登记另算
      .map((call) => call.args.originalPath);
    expect(paths).toEqual(["/inbox/mf-1/a.png", "/inbox/mf-2/b.pdf"]);
    const sent = chat.state.sendMessage.mock.calls.at(-1)[0];
    expect(sent.content).toBe(
      "<file:tf-a.png|a.png|/conv/t1/in/a.png> <file:tf-b.pdf|b.pdf|/conv/t1/in/b.pdf>\n看看",
    );
    expect(sent.imageAttachments).toEqual([
      { path: "/conv/t1/in/a.png", name: "a.png", mime_type: "image/png" },
    ]);
  });

  it("sends files without text, but still rejects an empty message", async () => {
    const file = { file_id: "mf-3", name: "c.txt", path: "/inbox/c.txt" };
    const base = { conversation_id: "t1" };
    const ack = await inbound("message.send", {
      ...base,
      client_msg_id: "c-only-file",
      text: "  ",
      attachments: [file],
    });
    expect(ack.ok).toBe(true);
    expect(chat.state.sendMessage.mock.calls.at(-1)[0].content).toBe(
      "<file:tf-c.txt|c.txt|/conv/t1/in/c.txt>",
    );
    const empty = await inbound("message.send", { ...base, client_msg_id: "c-0", attachments: [] });
    expect(empty).toMatchObject({ ok: false, code: "bad_request" });
    // 引用另一条对话（侧栏「引用到新对话」同一个标记）；只引用不写字也行。
    const quote = { ...base, client_msg_id: "c-q", text: "接着做", quote_conversation_id: "t1" };
    expect((await inbound("message.send", quote)).ok).toBe(true);
    const sent = chat.state.sendMessage.mock.calls.at(-1)[0].content;
    expect(sent).toMatch(/^<conversation:\[".*","t1"\]>\n接着做$/);
    const missing = { ...quote, client_msg_id: "c-q2", quote_conversation_id: "nope" };
    expect(await inbound("message.send", missing)).toMatchObject({ code: "not_found" });
    // 一次引用多个对话：quote_conversation_ids 去重、最多 3 个，标记连成一行；回执带 quotes 个数（旧电脑没有这个字段）
    chat.state.threads = [...chat.state.threads, thread("t2")];
    const multi = {
      ...base,
      client_msg_id: "c-q3",
      text: "对照一下",
      quote_conversation_ids: ["t1", "t2", "t1"],
    };
    expect(await inbound("message.send", multi)).toMatchObject({ ok: true, body: { quotes: 2 } });
    expect(chat.state.sendMessage.mock.calls.at(-1)[0].content).toMatch(
      /^<conversation:\[".*","t1"\]> <conversation:\[".*","t2"\]>\n对照一下$/,
    );
    const gone = { ...multi, client_msg_id: "c-q4", quote_conversation_ids: ["t1", "nope"] };
    expect(await inbound("message.send", gone)).toMatchObject({ code: "not_found" });
    chat.state.threads = chat.state.threads.filter((t: { id: string }) => t.id !== "t2");
  });
});

describe("message.edit and conversation.fork", () => {
  const user = (id: string, extra: Partial<ChatSegment> = {}): ChatSegment => ({
    ...approval(),
    id,
    turnId: `turn-${id}`,
    role: "user",
    segType: "user",
    content: "old",
    metadata: {},
    ...extra,
  });
  const reply = (id: string): ChatSegment => ({
    ...approval(),
    id,
    turnId: `turn-${id}`,
    segType: "assistant_final",
    content: "answer",
    metadata: {},
  });

  beforeEach(() => {
    forkBlock.value = null;
    chat.state.segmentsByThread.t1 = [
      user("u1"),
      reply("a1"),
      user("sys", { metadata: { systemOrigin: "wake" } }),
    ];
    chat.state.branchAndResend = vi.fn(
      async (_turn: string, _text: string, options: { onUserSegmentSaved?: () => void }) => {
        options.onUserSegmentSaved?.();
      },
    );
    chat.state.forkThread = vi.fn(async () => "t-fork");
  });

  it("re-sends from the edited user message like the desktop editor", async () => {
    const ack = await inbound("message.edit", {
      conversation_id: "t1",
      message_id: "u1",
      text: "new",
    });
    expect(ack).toEqual({ ok: true, body: { conversation_id: "t1" } });
    expect(chat.state.branchAndResend).toHaveBeenCalledWith(
      "turn-u1",
      "new",
      expect.objectContaining({ threadId: "t1", chatMode: "plan" }),
    );
  });

  it("refuses replies, system turns and running conversations with a reason", async () => {
    const edit = (message_id: string) =>
      inbound("message.edit", { conversation_id: "t1", message_id, text: "x" });
    expect(await edit("a1")).toMatchObject({ ok: false, code: "bad_request" });
    expect(await edit("sys")).toMatchObject({ ok: false, code: "bad_request" });
    expect(await edit("nope")).toMatchObject({ ok: false, code: "not_found" });
    chat.state.streamingByThread = { t1: { turnId: "x" } };
    expect(await edit("u1")).toMatchObject({ ok: false, code: "busy" });
    expect(chat.state.branchAndResend).not.toHaveBeenCalled();
  });

  it("forks at an Agent reply and returns the new conversation", async () => {
    const ack = await inbound("conversation.fork", { conversation_id: "t1", message_id: "a1" });
    expect(ack).toEqual({ ok: true, body: { conversation_id: "t-fork" } });
    expect(chat.state.forkThread).toHaveBeenCalledWith("t1", "turn-a1");
    expect(
      await inbound("conversation.fork", { conversation_id: "t1", message_id: "u1" }),
    ).toMatchObject({ ok: false, code: "bad_request" });
    forkBlock.value = "task";
    expect(
      await inbound("conversation.fork", { conversation_id: "t1", message_id: "a1" }),
    ).toMatchObject({ ok: false, code: "bad_request", message: expect.stringContaining("task") });
  });
});

describe("models", () => {
  it("lists the selector's catalog with display efforts and answers not_modified", async () => {
    const first = await inbound("models.list", {});
    expect(first.ok).toBe(true);
    const body = (first as { body: Record<string, any> }).body;
    expect(body.default_key).toBe("model-a");
    // 专属在前，其余按厂商；档位按选择器顺序（低→高）给显示文字。
    const keys = body.items.map((item: { key: string }) => item.key);
    expect(keys).toEqual(["vip-1", "model-a", "claude-x"]);
    expect(body.items[2]).toEqual({
      key: "claude-x",
      name: "Claude X",
      vendor: "Claude",
      efforts: ["中", "高"],
      default_effort: "中",
    });
    expect(await inbound("models.list", { etag: body.etag })).toEqual({
      ok: true,
      body: { not_modified: true, etag: body.etag },
    });
    model.state.selectedModelKey = "claude-x";
    const changed = await inbound("models.list", { etag: body.etag });
    expect((changed as { body: Record<string, any> }).body.etag).not.toBe(body.etag);
  });

  it("carries model, effort and mode on each conversation", async () => {
    model.state.modelByThread = { t1: "claude-x" };
    await inbound("sync", {});
    const snapshot = pushed.find((frame) => frame.kind === "snapshot");
    expect(snapshot?.body.conversations[0]).toMatchObject({
      model_key: "claude-x",
      effort: "中",
      mode: "plan",
    });
  });

  it("applies model, effort and mode before sending", async () => {
    const ack = await inbound("message.send", {
      client_msg_id: "m1",
      conversation_id: "t1",
      text: "go",
      model_key: "claude-x",
      effort: "高",
      mode: "complex",
    });
    expect(ack).toEqual({ ok: true, body: { conversation_id: "t1" } });
    expect(model.state.selectThreadModelEffort).toHaveBeenCalledWith("t1", "claude-x", "high");
    expect(chat.state.setThreadMode).toHaveBeenCalledWith("t1", "complex");
    expect(chat.state.sendMessage.mock.calls[0][0]).toMatchObject({
      modelKey: "claude-x",
      chatMode: "complex",
      reasoningEffort: "high",
    });
  });

  it("refuses unknown values instead of falling back", async () => {
    for (const extra of [
      { model_key: "nope" },
      { effort: "高" }, // model-a 没有档位
      { model_key: "claude-x", effort: "turbo" },
      { mode: "auto" },
    ]) {
      expect(
        await inbound("message.send", {
          client_msg_id: `bad-${JSON.stringify(extra)}`,
          conversation_id: "t1",
          text: "x",
          ...extra,
        }),
      ).toMatchObject({ ok: false, code: "bad_request" });
    }
    expect(
      await inbound("message.send", { client_msg_id: "f", text: "x", mode: "focus" }),
    ).toMatchObject({ ok: false, code: "rejected" });
    expect(chat.state.createThread).not.toHaveBeenCalled();
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    expect(model.state.setThreadModel).not.toHaveBeenCalled();
  });

  it("reports a refused mode switch", async () => {
    chat.state.setThreadMode = vi.fn(async () => false);
    expect(
      await inbound("message.send", {
        client_msg_id: "r1",
        conversation_id: "t1",
        text: "x",
        mode: "chat",
      }),
    ).toMatchObject({ ok: false, code: "rejected" });
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
  });
});

describe("need.resolve", () => {
  it("approves through the desktop path, first one wins", async () => {
    expect(await inbound("need.resolve", { need_id: "a:ap1", decision: "allow" })).toEqual({
      ok: true,
    });
    expect(chat.state.submitToolApproval).toHaveBeenCalledWith(
      "ap1",
      true,
      "terminal",
      "once",
      "t1",
    );
    expect(await inbound("need.resolve", { need_id: "a:ap1", decision: "reject" })).toMatchObject({
      ok: false,
      code: "need_already_resolved",
    });
  });

  it("keeps secrets on the desktop", async () => {
    expect(
      await inbound("need.resolve", { need_id: "q:q1", decision: "answer", answer: "hunter2" }),
    ).toMatchObject({ ok: false, code: "forbidden" });
    expect(chat.state.submitQuestionAnswer).not.toHaveBeenCalled();
  });

  it("lets the phone decline a secret question like the desktop card", async () => {
    const decline = (need_id: string) => inbound("need.resolve", { need_id, decision: "decline" });
    expect(await decline("a:ap1")).toMatchObject({ code: "bad_request" });
    expect(await decline("q:q1")).toMatchObject({ code: "need_expired" }); // mock 不落答案
    expect(JSON.parse(chat.state.submitQuestionAnswer.mock.calls[0][1]).answers[0]).toEqual({
      question_id: "c",
      selected: ["credential_declined"],
      free_text: "",
    });
  });
});

describe("turn.stop and sync", () => {
  it("stops a running turn as a user stop", async () => {
    chat.state.streamingByThread = { t1: true };
    expect(await inbound("turn.stop", { conversation_id: "t1" })).toEqual({
      ok: true,
      body: { stopped: true },
    });
    expect(chat.state.stopStreaming).toHaveBeenCalledWith("t1", "user_stop");
  });

  it("answers sync with a snapshot carrying the open needs", async () => {
    expect(await inbound("sync", {})).toEqual({ ok: true });
    const snapshot = pushed.find((frame) => frame.kind === "snapshot");
    expect(snapshot?.deviceId).toBe("dev1");
    expect(snapshot?.body.projects).toEqual([
      { id: "w1", name: "Proj", count: 0, kind: "local", pinned: false, folders: [] },
    ]);
    expect(snapshot?.body.needs.map((need: { id: string }) => need.id)).toEqual(["a:ap1", "q:q1"]);
    expect(snapshot?.body.conversations[0]).toMatchObject({ id: "t1", waiting: true });
  });

  it("closes a timed card as expired at its deadline even if the turn is still running", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(5_000_000);
      resetMobileBridgeForTest(["dev1"]);
      chat.state.segmentsByThread.t1 = [
        {
          ...secretQuestion(),
          createdAt: 5_000_000,
          metadata: { questionId: "q9", question: "清理旧分支？", timeoutSeconds: 30 },
        },
      ];
      chat.state.streamingByThread = { t1: true };
      expect(await inbound("sync", {})).toEqual({ ok: true });
      const snapshot = pushed.find((frame) => frame.kind === "snapshot");
      expect(snapshot?.body.needs).toMatchObject([{ id: "q:q9", expires_at: 5_030_000 }]);
      pushed.length = 0;

      vi.advanceTimersByTime(29_000);
      expect(pushed.filter((frame) => frame.kind === "need.closed")).toEqual([]);
      vi.advanceTimersByTime(3_000);
      expect(pushed.filter((frame) => frame.kind === "need.closed")).toMatchObject([
        { deviceId: null, body: { need_id: "q:q9", resolution: "expired", by: "timeout" } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
