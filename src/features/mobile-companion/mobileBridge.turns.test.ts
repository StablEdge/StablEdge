/**
 * 对话明细分批加载（窗口投影）：`conversation.open{paged}`、`conversation.turn`、旧手机整窗只发给在看的
 * 设备且只带最近 6 轮、`conversation.close` 后不再推明细。mobileBridge.test.ts 行数锁在基线，用例放这里。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import type { JsonValue } from "../../generated/commands";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const pushed = vi.hoisted(() => [] as Array<{ deviceId: string | null; kind: string; body: any }>);

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => ({ models: [], selectedModelKey: "", modelByThread: {}, effortByModel: {} }),
    subscribe: () => () => undefined,
  },
  resolveThreadModelKey: () => "",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({ state: { workspaces: [] } }),
    subscribe: () => () => undefined,
  },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => null) }));
vi.mock("../../stores/chatActions/threadForkAction", () => ({ threadForkBlocker: () => null }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async (deviceId: string | null, kind: string, body: unknown) => {
    pushed.push({ deviceId, kind, body });
    return 1;
  },
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));
vi.mock("./bridgeActivity", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activityOf: () => undefined,
  hydrateUsage: () => undefined,
}));

import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";

/** mobileBridge.ts `FLUSH_MS`。 */
const FLUSH_MS = 500;
const DETAIL_KINDS = new Set(["conversation.messages", "conversation.turn"]);

const thread = (id: string): Thread => ({ id, title: id, createdAt: 0, updatedAt: 1 });
const seg = (id: string, turnId: string, seqNo: number, role: string, segType: string) =>
  ({
    id,
    threadId: "t1",
    turnId,
    seqNo,
    createdAt: seqNo,
    role,
    segType,
    content: id,
  }) as ChatSegment;
const rounds = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    seg(`u${i + 1}`, `r${i + 1}`, i * 2 + 1, "user", "user"),
    seg(`a${i + 1}`, `r${i + 1}`, i * 2 + 2, "assistant", "assistant_final"),
  ]).flat();

const inbound = (device: string, type: string, body: Record<string, unknown>) =>
  handleInbound({ device_id: device, frame_id: `f-${type}`, type, body: body as JsonValue });

/** 借 `turn.stop`（对话不存在）排一次 flush，再走完防抖。 */
async function flush(): Promise<void> {
  await inbound("", "turn.stop", { conversation_id: "__flush__" });
  vi.advanceTimersByTime(FLUSH_MS);
}

const details = () =>
  pushed
    .filter((frame) => DETAIL_KINDS.has(frame.kind))
    .map(({ deviceId, kind, body }) => ({
      deviceId,
      kind,
      body,
    }));

function setSegments(segments: ChatSegment[], streaming: boolean): void {
  chat.state.segmentsByThread = { t1: segments };
  chat.state.streamingByThread = streaming ? { t1: true } : {};
}

beforeEach(() => {
  vi.useFakeTimers();
  pushed.length = 0;
  resetMobileBridgeForTest(["p1", "p2", "p3"]);
  chat.state = {
    threads: [thread("t1")],
    segmentsByThread: { t1: rounds(1) },
    renderPagesByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: {},
    contextUsageByThread: {},
    stopStreaming: vi.fn(),
    ensureThreadHydrated: vi.fn(async () => undefined),
  };
});

afterEach(() => {
  resetMobileBridgeForTest();
  vi.useRealTimers();
});

describe("conversation.open{paged}", () => {
  it("不读全量、不推整窗，直接回 ok；重复打开也一样", async () => {
    expect(
      await inbound("p1", "conversation.open", { conversation_id: "t1", paged: true }),
    ).toEqual({
      ok: true,
    });
    expect(
      await inbound("p1", "conversation.open", { conversation_id: "t1", paged: true }),
    ).toEqual({
      ok: true,
    });
    expect(chat.state.ensureThreadHydrated).not.toHaveBeenCalled();
    expect(details()).toEqual([]);
    await flush();
    expect(details()).toEqual([]);
  });

  it("不带 paged 照旧读全量并只给这一台推整窗", async () => {
    await inbound("p2", "conversation.open", { conversation_id: "t1" });
    expect(chat.state.ensureThreadHydrated).toHaveBeenCalledWith("t1");
    expect(details().map((frame) => [frame.deviceId, frame.kind])).toEqual([
      ["p2", "conversation.messages"],
    ]);
  });
});

describe("conversation.turn", () => {
  it("只推给分页打开着的设备；新一轮带目录条目，跑完补推一帧不带 running", async () => {
    await inbound("p1", "conversation.open", { conversation_id: "t1", paged: true });
    await inbound("p2", "conversation.open", { conversation_id: "t1" });
    pushed.length = 0;

    setSegments([...rounds(1), seg("u2", "r2", 3, "user", "user")], true);
    await flush();
    const started = details();
    expect(started.map((frame) => [frame.deviceId, frame.kind])).toEqual([
      ["p1", "conversation.turn"],
      ["p2", "conversation.messages"],
    ]);
    expect(started[0].body).toMatchObject({
      conversation_id: "t1",
      turn: { id: "r2", seq: 3, running: true },
      outline_item: { id: "r2", seq: 3, source: "user", title: "u2" },
    });
    expect(typeof started[0].body.cursor).toBe("number");

    pushed.length = 0;
    setSegments(rounds(2), false);
    await flush();
    const ended = details().find((frame) => frame.kind === "conversation.turn");
    expect(ended?.deviceId).toBe("p1");
    expect(ended?.body.turn.messages.map((m: { id: string }) => m.id)).toEqual(["u2", "a2"]);
    expect(ended?.body.turn).not.toHaveProperty("running");
    expect(ended?.body).not.toHaveProperty("outline_item");
  });
});

describe("旧手机整窗", () => {
  it("只带最近 6 轮，前面还有就标 more_on_desktop", async () => {
    setSegments(rounds(8), false);
    await inbound("p2", "conversation.open", { conversation_id: "t1" });
    const [frame] = details();
    expect(frame.body.messages[0].id).toBe("u3");
    expect(frame.body.messages[frame.body.messages.length - 1].id).toBe("a8");
    expect(frame.body.more_on_desktop).toBe(true);
  });

  it("变化只推给打开着的旧手机，不广播", async () => {
    await inbound("p2", "conversation.open", { conversation_id: "t1" });
    pushed.length = 0;
    setSegments(rounds(2), false);
    await flush();
    expect(details().map((frame) => frame.deviceId)).toEqual(["p2"]);
  });
});

describe("conversation.close", () => {
  it("关掉后这台不再收；都关了就不再跟踪这条对话", async () => {
    await inbound("p1", "conversation.open", { conversation_id: "t1", paged: true });
    await inbound("p2", "conversation.open", { conversation_id: "t1" });
    await inbound("p1", "conversation.close", { conversation_id: "t1" });
    pushed.length = 0;
    setSegments(rounds(2), true);
    await flush();
    expect(details().map((frame) => [frame.deviceId, frame.kind])).toEqual([
      ["p2", "conversation.messages"],
    ]);

    await inbound("p2", "conversation.close", { conversation_id: "t1" });
    pushed.length = 0;
    setSegments(rounds(3), false);
    await flush();
    const detailOrAppend = (kind: string) =>
      DETAIL_KINDS.has(kind) || kind === "conversation.append";
    expect(pushed.filter((frame) => detailOrAppend(frame.kind))).toEqual([]);
  });
});
