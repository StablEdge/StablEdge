import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import type { JsonValue } from "../../generated/commands";

// 测试替身与 mobileBridge.test.ts 同一套：message.send 走完整的入站路径。
const chat = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
const model = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  listeners: new Set<(state: Record<string, unknown>) => void>(),
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => model.state,
    subscribe: (listener: (state: Record<string, unknown>) => void) => {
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
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async (_cmd: string, args: { originalName: string }) => ({
    id: `tf-${args.originalName}`,
    stored_path: `/conv/t1/in/${args.originalName}`,
    stored_name: args.originalName,
    is_image: false,
    thumbnail_data_url: null,
  })),
}));
vi.mock("../../stores/chatActions/threadForkAction", () => ({
  threadForkBlocker: () => null,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async () => 1,
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));

import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { MAX_QUOTES, quoteMarkers } from "./bridgeQuote";
import { sentAck } from "./bridgeSend";
import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";

const thread = (id: string): Thread => ({ id, title: id, createdAt: 0, updatedAt: 1 });
/** 比上限多一个：t1 … t4。 */
const THREAD_IDS = Array.from({ length: MAX_QUOTES + 1 }, (_, index) => `t${index + 1}`);
const [FIRST, SECOND] = THREAD_IDS;
const MISSING = "nope";
/** 引用标记：只认 id，标题不锁；标题那一段不许跨到下一个标记。 */
const marker = (id: string) => `<conversation:\\["[^"]*","${id}"\\]>`;
const line = (ids: string[], text = "") =>
  new RegExp(`^${ids.map(marker).join(" ")}${text ? `\\n${text}` : ""}$`);

/** 交给桌面发送的正文，按发送顺序。 */
const sent: string[] = [];
const makeChat = () => ({
  threads: THREAD_IDS.map(thread),
  segmentsByThread: { [FIRST]: [] },
  renderPagesByThread: {},
  streamingByThread: {} as Record<string, boolean>,
  modeTransitioningByThread: {},
  statusTextByThread: {},
  errorNoticeByThread: {},
  fileOutputsByThread: {},
  modeByThread: { [FIRST]: "plan" },
  setThreadMode: vi.fn(async () => true),
  sendMessage: (options: { content: string; onUserSegmentSaved?: () => void }) => {
    sent.push(options.content);
    options.onUserSegmentSaved?.();
  },
  stopStreaming: vi.fn(),
  ensureThreadHydrated: vi.fn(async () => undefined),
});
let live = makeChat();

let nextClientId = 0;
/** 发一条 message.send 到第一个对话；每次换一个 client_msg_id，不被去重挡住。 */
const send = (body: Record<string, unknown>) => {
  nextClientId += 1;
  const frame: Record<string, unknown> = {
    conversation_id: FIRST,
    client_msg_id: `c-${nextClientId}`,
    ...body,
  };
  return handleInbound({
    device_id: "dev1",
    frame_id: `f-${nextClientId}`,
    type: "message.send",
    body: frame as JsonValue,
  });
};

beforeEach(() => {
  sent.length = 0;
  resetMobileBridgeForTest();
  useQueuedMessageStore.getState().clear(FIRST);
  model.state = {
    models: [{ key: "model-a", label: "A", displayName: "Model A" }],
    selectedModelKey: "model-a",
    modelByThread: {},
    effortByModel: {},
    setThreadModel: vi.fn(),
    selectThreadModelEffort: vi.fn(),
  };
  live = makeChat();
  chat.state = live;
});

describe("quoteMarkers", () => {
  it("returns an empty marker when nothing is quoted", () => {
    expect(quoteMarkers({})).toEqual({ marker: "", count: 0 });
    expect(quoteMarkers({ quote_conversation_ids: [] })).toEqual({ marker: "", count: 0 });
  });

  it("dedupes, keeps the order and joins the markers with a space", () => {
    const quoted = quoteMarkers({ quote_conversation_ids: [FIRST, SECOND, FIRST] });
    expect(quoted?.count).toBe(2);
    expect(quoted?.marker).toMatch(line([FIRST, SECOND]));
  });

  it("keeps at most MAX_QUOTES conversations, counted after deduping", () => {
    const quoted = quoteMarkers({ quote_conversation_ids: [FIRST, ...THREAD_IDS] });
    expect(quoted?.count).toBe(MAX_QUOTES);
    expect(quoted?.marker).toMatch(line(THREAD_IDS.slice(0, MAX_QUOTES)));
  });

  it("drops entries that are not ids, and is null when any conversation is missing", () => {
    expect(quoteMarkers({ quote_conversation_ids: [1, "", null, SECOND] })?.count).toBe(1);
    expect(quoteMarkers({ quote_conversation_ids: [FIRST, MISSING] })).toBeNull();
    expect(quoteMarkers({ quote_conversation_id: MISSING })).toBeNull();
  });

  it("prefers the list over the single field, and falls back when the list is not an array", () => {
    const both = { quote_conversation_ids: [SECOND], quote_conversation_id: FIRST };
    expect(quoteMarkers(both)?.marker).toMatch(line([SECOND]));
    const single = { quote_conversation_ids: SECOND, quote_conversation_id: FIRST };
    expect(quoteMarkers(single)?.marker).toMatch(line([FIRST]));
  });
});

describe("sentAck", () => {
  it("adds quotes only when something was quoted", () => {
    expect(sentAck(FIRST, 0)).toEqual({ ok: true, body: { conversation_id: FIRST } });
    expect(sentAck(FIRST, 2)).toEqual({ ok: true, body: { conversation_id: FIRST, quotes: 2 } });
    expect(sentAck(FIRST, 1, { queued: true })).toEqual({
      ok: true,
      body: { conversation_id: FIRST, queued: true, quotes: 1 },
    });
  });
});

describe("message.send quoting conversations", () => {
  it("quotes several conversations on one line and reports how many", async () => {
    // 手机同时带单个字段（= 第一个）兼容旧电脑；新电脑以数组为准。
    const ack = await send({
      text: "对照一下",
      quote_conversation_ids: [FIRST, SECOND, FIRST],
      quote_conversation_id: FIRST,
    });
    expect(ack).toEqual({ ok: true, body: { conversation_id: FIRST, quotes: 2 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(line([FIRST, SECOND], "对照一下"));
  });

  it("caps the quotes at MAX_QUOTES, and works without any text", async () => {
    const ack = await send({ quote_conversation_ids: THREAD_IDS });
    expect(ack).toEqual({ ok: true, body: { conversation_id: FIRST, quotes: MAX_QUOTES } });
    expect(sent[0]).toMatch(line(THREAD_IDS.slice(0, MAX_QUOTES)));
  });

  it("refuses the whole message when one quoted conversation is missing", async () => {
    const ack = await send({ text: "对照一下", quote_conversation_ids: [FIRST, MISSING] });
    expect(ack).toMatchObject({ ok: false, code: "not_found" });
    expect(sent).toEqual([]);
  });

  it("still takes the single field from older phones", async () => {
    const ack = await send({ text: "接着做", quote_conversation_id: SECOND });
    expect(ack).toEqual({ ok: true, body: { conversation_id: FIRST, quotes: 1 } });
    expect(sent[0]).toMatch(line([SECOND], "接着做"));
  });

  it("leaves quotes out of the receipt when nothing is quoted", async () => {
    const ack = await send({ text: "hi", quote_conversation_ids: [] });
    expect(ack).toEqual({ ok: true, body: { conversation_id: FIRST } });
    expect(sent).toEqual(["hi"]);
  });

  it("reports the count when the message is queued behind a running turn", async () => {
    live.streamingByThread = { [FIRST]: true };
    const ack = await send({ text: "稍后看", quote_conversation_ids: [SECOND, FIRST] });
    expect(ack).toEqual({
      ok: true,
      body: { conversation_id: FIRST, queued: true, quotes: 2 },
    });
    expect(sent).toEqual([]);
    const queue = useQueuedMessageStore.getState().queueByThread[FIRST] ?? [];
    expect(queue).toHaveLength(1);
    expect(queue[0].options.content).toMatch(line([SECOND, FIRST], "稍后看"));
    useQueuedMessageStore.getState().clear(FIRST);
  });
});
