/**
 * `agent.lite.threads.get`：只能读本插件建的对话；只给用户消息和回复正文；从旧到新；`before` 翻页；
 * 消息完整在内存里读内存，否则从库里倒着翻页（契约 §3.3、第 10 节第 6 条）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/historyTypes";
import { PLUGIN_WORKSPACE_ERROR as ERROR } from "../../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  useOwnedThreadsStore,
} from "../../plugin-agent-lite";
import { AGENT_LITE_HISTORY_PAGE_SCALE as SCALE } from "./constants";
import { getAgentLiteThreadMessages } from "./threadMessages";

interface FakeChat {
  threads: Array<{ id: string }>;
  segmentsByThread: Record<string, ChatSegment[]>;
}
const chat = vi.hoisted(() => ({ state: { threads: [], segmentsByThread: {} } as FakeChat }));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state },
}));

const store = vi.hoisted(() => ({ loadPage: vi.fn(), hydrated: vi.fn() }));
vi.mock("../../../stores/chatActions/threadLoadAction", () => ({ loadPage: store.loadPage }));
vi.mock("../../../stores/chatHydrationGate", () => ({ isThreadHydrated: store.hydrated }));

const PLUGIN = "demo.notes";
const THREAD = "thread-1";
const DEFAULT_LIMIT = 50;

function segment(seqNo: number, overrides: Partial<ChatSegment> = {}): ChatSegment {
  return {
    id: `m${seqNo}`,
    role: seqNo % 2 === 1 ? "user" : "assistant",
    segType: seqNo % 2 === 1 ? "user" : "assistant_final",
    content: `text-${seqNo}`,
    seqNo,
    createdAt: seqNo * 1_000,
    ...overrides,
  } as ChatSegment;
}

function range(from: number, to: number): ChatSegment[] {
  return Array.from({ length: to - from + 1 }, (_, index) => segment(from + index));
}

function page(segments: ChatSegment[], hasMore: boolean) {
  const minSeqNo = segments.length ? Math.min(...segments.map((item) => item.seqNo)) : null;
  return { segments, minSeqNo, hasMore };
}

function ids(result: { messages: Array<{ id: string }> }): string[] {
  return result.messages.map((message) => message.id);
}

function get(limit = DEFAULT_LIMIT, before?: string, pluginId = PLUGIN) {
  return getAgentLiteThreadMessages(pluginId, THREAD, limit, before);
}

function inMemory(segments: ChatSegment[]): void {
  chat.state.segmentsByThread = { [THREAD]: segments };
  store.hydrated.mockReturnValue(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  chat.state = { threads: [{ id: THREAD }], segmentsByThread: {} };
  store.hydrated.mockReturnValue(false);
  useOwnedThreadsStore.setState({ threads: { [THREAD]: { pluginId: PLUGIN, createdAt: 1 } } });
});

describe("能不能读", () => {
  it("不是本插件建的对话（别的插件建的、用户自己的）被拒，不读内存也不读库", async () => {
    inMemory(range(1, 2));

    await expect(get(DEFAULT_LIMIT, undefined, "other.plugin")).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    useOwnedThreadsStore.setState({ threads: {} });
    await expect(get()).rejects.toMatchObject({ code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
    expect(store.loadPage).not.toHaveBeenCalled();
  });

  it("是本插件建的但已被用户删掉：对话不存在", async () => {
    chat.state.threads = [];

    await expect(get()).rejects.toMatchObject({ kind: KIND.THREAD_NOT_FOUND });
    expect(store.loadPage).not.toHaveBeenCalled();
  });
});

describe("给哪些消息", () => {
  it("只给用户消息和回复正文，按 seqNo 从旧到新，字段是 id / role / text / created_at", async () => {
    inMemory([
      segment(4),
      segment(1),
      segment(2, { segType: "thinking" }),
      segment(3, { role: "tool", segType: "tool_result" } as Partial<ChatSegment>),
      segment(5, { metadata: { hidden: true } } as Partial<ChatSegment>),
      segment(7, { metadata: { systemOrigin: "subagent" } } as Partial<ChatSegment>),
      segment(9, { content: "" }),
    ]);

    await expect(get()).resolves.toEqual({
      messages: [
        { id: "m1", role: "user", text: "text-1", created_at: 1_000 },
        { id: "m4", role: "assistant", text: "text-4", created_at: 4_000 },
      ],
      has_more: false,
    });
    expect(store.loadPage).not.toHaveBeenCalled();
  });
});

describe("消息完整在内存里：读内存", () => {
  it("超过 limit 只给最新的 limit 条，has_more 为 true", async () => {
    inMemory(range(1, DEFAULT_LIMIT + 1));

    const result = await get();

    expect(result.messages).toHaveLength(DEFAULT_LIMIT);
    expect(result.messages[0].id).toBe("m2");
    expect(result.messages.at(-1)?.id).toBe(`m${DEFAULT_LIMIT + 1}`);
    expect(result.has_more).toBe(true);
  });

  it("before 取比它更早的一页；翻到头 has_more 为 false", async () => {
    inMemory(range(1, 5));

    const second = await get(2, "m4");
    const last = await get(2, "m2");

    expect(ids(second)).toEqual(["m2", "m3"]);
    expect(second.has_more).toBe(true);
    expect(ids(last)).toEqual(["m1"]);
    expect(last.has_more).toBe(false);
  });

  it("before 不是这条对话里给得出的消息 id：参数不合法", async () => {
    inMemory(range(1, 3));

    await expect(get(2, "m99")).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      details: { field: "before" },
    });
  });
});

describe("内存里没有或不完整：从库里倒着翻页", () => {
  it("内存里有段但没加载完整时也读库", async () => {
    chat.state.segmentsByThread = { [THREAD]: range(5, 6) };
    store.loadPage.mockResolvedValue(page(range(1, 6), false));

    expect(ids(await get())).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(store.loadPage).toHaveBeenCalledExactlyOnceWith(THREAD, undefined, SCALE);
  });

  it("一页不够就按 minSeqNo 往前翻，攒够 limit + 1 条为止", async () => {
    store.loadPage
      .mockResolvedValueOnce(page(range(5, 6), true))
      .mockResolvedValueOnce(page(range(3, 4), true));

    const result = await get(2);

    expect(ids(result)).toEqual(["m5", "m6"]);
    expect(result.has_more).toBe(true);
    expect(store.loadPage.mock.calls).toEqual([
      [THREAD, undefined, SCALE],
      [THREAD, 5, SCALE],
    ]);
  });

  it("翻到头正好 limit 条：has_more 为 false", async () => {
    store.loadPage.mockResolvedValueOnce(page(range(5, 6), false));

    await expect(get(2)).resolves.toMatchObject({ has_more: false });
  });

  it("before 在后面的页上：翻到它才开始攒", async () => {
    store.loadPage
      .mockResolvedValueOnce(page(range(5, 6), true))
      .mockResolvedValueOnce(page(range(3, 4), true))
      .mockResolvedValueOnce(page(range(1, 2), false));

    const result = await get(2, "m3");

    expect(ids(result)).toEqual(["m1", "m2"]);
    expect(result.has_more).toBe(false);
  });

  it("before 在一页中间：只取这一页里比它早的", async () => {
    store.loadPage.mockResolvedValueOnce(page(range(1, 6), false));

    expect(ids(await get(DEFAULT_LIMIT, "m4"))).toEqual(["m1", "m2", "m3"]);
  });

  it("翻到头也没找到 before：参数不合法", async () => {
    store.loadPage.mockResolvedValueOnce(page(range(1, 2), false));

    await expect(get(2, "m99")).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      details: { field: "before" },
    });
  });

  it("游标没有变小就停下，不空转", async () => {
    store.loadPage
      .mockResolvedValueOnce(page(range(5, 5), true))
      .mockResolvedValue({ segments: [], minSeqNo: 5, hasMore: true });

    expect(ids(await get(2))).toEqual(["m5"]);
    expect(store.loadPage).toHaveBeenCalledTimes(2);
  });
});
