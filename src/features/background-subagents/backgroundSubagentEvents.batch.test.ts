import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: vi.fn(async () => null),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
  scheduleStreamingSave: vi.fn(),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { applyBackgroundEvent, applyBackgroundEvents } = await import("./backgroundSubagentEvents");

const THREAD = "thread-batch";
const CHILD = "subagent-w1";
const NOW = 1_700_000_000_000;

function segment(over: Partial<ChatSegment>): ChatSegment {
  return {
    id: `s-${over.seqNo}`,
    threadId: THREAD,
    turnId: "t1",
    role: "assistant",
    segType: "assistant_final",
    content: "",
    seqNo: 1,
    createdAt: 1,
    ...over,
  } as ChatSegment;
}

/** 父对话段；`for...of` 遍历次数记在 `scans` 上，用来判断有没有扫父段。 */
function parentSegments(): { segments: ChatSegment[]; scans: () => number } {
  let scans = 0;
  const segments = [
    segment({ seqNo: 1, role: "user", segType: "user", turnId: "t0" }),
    segment({ seqNo: 2 }),
    segment({
      seqNo: 3,
      segType: "worker_group",
      metadata: {
        workerGroup: {
          workers: [{ id: "w1", title: "调研", status: "running", parentThreadId: THREAD }],
          allDone: false,
        },
      },
    }),
    segment({ seqNo: 4, turnId: "t2" }),
  ];
  Object.defineProperty(segments, Symbol.iterator, {
    value: function iterate(this: ChatSegment[]) {
      scans += 1;
      return Array.prototype[Symbol.iterator].call(this);
    },
  });
  return { segments, scans: () => scans };
}

const token = (content: string) => ({ type: "worker_token", worker_id: "w1", content });
const MIXED_EVENTS: Record<string, unknown>[] = [
  { type: "worker_thinking", worker_id: "w1", content: "想一想" },
  { type: "worker_tool_start", worker_id: "w1", call_id: "c1", tool: "read_file", input: "{}" },
  { type: "worker_tool_result", worker_id: "w1", call_id: "c1", tool: "read_file", output: "ok" },
  token("结论"),
  token("写完"),
  { type: "worker_done", worker_id: "w1", success: true, answer: "好了" },
  token("迟到"),
];

function reset(): { scans: () => number } {
  const parent = parentSegments();
  useChatStore.setState({
    segmentsByThread: { [THREAD]: parent.segments },
    subagentTabs: {},
  });
  return parent;
}

function snapshotState() {
  const state = useChatStore.getState();
  return {
    parent: state.segmentsByThread[THREAD].map((item) => ({ ...item })),
    child: state.segmentsByThread[CHILD],
    tabs: state.subagentTabs,
  };
}

describe("background subagent event batching", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("子线程事件不扫父对话段", () => {
    const parent = reset();
    applyBackgroundEvent(THREAD, token("a"));
    applyBackgroundEvents(THREAD, [token("b"), token("c")]);
    expect(parent.scans()).toBe(0);
    expect(useChatStore.getState().segmentsByThread[CHILD].at(-1)?.content).toBe("abc");
  });

  it("需要卡片回合的事件照旧在父段里找到子代理卡片", () => {
    const parent = reset();
    applyBackgroundEvents(THREAD, [
      { type: "worker_done", worker_id: "w1", success: true, answer: "好了" },
    ]);
    expect(parent.scans()).toBeGreaterThan(0);
    const card = useChatStore
      .getState()
      .segmentsByThread[THREAD].find((item) => item.segType === "worker_group");
    const workers = (card?.metadata?.workerGroup as { workers: { status: string }[] }).workers;
    expect(workers[0].status).toBe("done");
  });

  it("一批 N 个子线程事件只写一次 store，结果与逐条应用相同", () => {
    const events = Array.from({ length: 20 }, (_, index) => token(`t${index} `));
    reset();
    for (const evt of events) applyBackgroundEvent(THREAD, evt);
    const sequential = snapshotState();

    reset();
    const listener = vi.fn();
    const unsubscribe = useChatStore.subscribe(listener);
    applyBackgroundEvents(THREAD, events);
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(snapshotState()).toEqual(sequential);
  });

  it("混合批次按顺序应用，最终状态与逐条应用相同", () => {
    reset();
    for (const evt of MIXED_EVENTS) applyBackgroundEvent(THREAD, evt);
    const sequential = snapshotState();

    reset();
    applyBackgroundEvents(THREAD, MIXED_EVENTS);
    const batched = snapshotState();
    expect(batched).toEqual(sequential);
    expect(batched.child.map((item) => item.segType)).toEqual([
      "thinking",
      "tool_call",
      "tool_result",
      "assistant_final",
    ]);
  });

  it("空批次不写 store", () => {
    reset();
    const listener = vi.fn();
    const unsubscribe = useChatStore.subscribe(listener);
    applyBackgroundEvents(THREAD, []);
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});
