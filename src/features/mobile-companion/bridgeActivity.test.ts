import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { TerminalSessionInfo } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { contextOf, subagentsOf, terminalsOf, todosOf, TODO_TEXT_LIMIT } from "./bridgeActivity";

let seq = 0;
const seg = (partial: Partial<ChatSegment>): ChatSegment =>
  ({
    id: `s${++seq}`,
    threadId: "t1",
    turnId: "turn",
    seqNo: seq,
    createdAt: seq,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...partial,
  }) as ChatSegment;

const todoSeg = (todos: { content: string; status: string }[]) =>
  seg({
    segType: "todo_list",
    metadata: { todos: todos.map((t, i) => ({ id: `${i}`, activeForm: "", ...t })) },
  });

const term = (partial: Partial<TerminalSessionInfo>): TerminalSessionInfo =>
  ({
    shell_id: "term-1",
    owner: "agent",
    thread_id: "t1",
    kind: "local",
    shell: "bash",
    status: "running",
    command: "npm test",
    cwd: "/",
    created_at_ms: 1,
    exit_code: null,
    process_id: null,
    log_path: "",
    ...partial,
  }) as TerminalSessionInfo;

describe("todosOf", () => {
  it("uses the latest list and maps states", () => {
    const segments = [
      todoSeg([{ content: "old", status: "pending" }]),
      todoSeg([
        { content: "a".repeat(200), status: "completed" },
        { content: "b", status: "in_progress" },
        { content: "c", status: "pending" },
      ]),
    ];
    const todos = todosOf(segments);
    expect(todos.map((t) => t.state)).toEqual(["done", "active", "pending"]);
    expect(todos[0].text.length).toBe(TODO_TEXT_LIMIT + 1);
  });

  it("hides a fully completed list like the desktop progress bar", () => {
    expect(todosOf([todoSeg([{ content: "x", status: "completed" }])])).toEqual([]);
  });
});

describe("terminalsOf", () => {
  it("keeps only agent terminals of this conversation, running first", () => {
    const sessions = [
      term({ shell_id: "done", status: "exited", exit_code: 0, created_at_ms: 9 }),
      term({ shell_id: "run", created_at_ms: 2 }),
      term({ shell_id: "other", thread_id: "t2" }),
      term({ shell_id: "mine", owner: "user" }),
    ];
    const out = terminalsOf(sessions, "t1");
    expect(out.map((t) => t.id)).toEqual(["run", "done"]);
    expect(out[1]).toMatchObject({ running: false, status: "exited", exit_code: 0 });
  });
});

describe("subagentsOf", () => {
  it("merges worker groups with the background poller", () => {
    const segments = [
      seg({
        segType: "worker_group",
        metadata: {
          agentName: "researcher",
          workerGroup: {
            allDone: false,
            workers: [
              { id: "w1", title: "调研", status: "done" },
              { id: "w2", title: "改代码", status: "pending" },
            ],
          },
        },
      }),
    ];
    const polled = [
      { worker_id: "w2", name: "operator", title: "改代码" },
      { worker_id: "w3", name: "quick", title: "查配置" },
      { worker_id: "sh", kind: "terminal", name: "", title: "wait" },
    ];
    const out = subagentsOf(segments, polled);
    expect(out.map((s) => [s.id, s.role, s.running])).toEqual([
      ["w3", "quick", true],
      ["w2", "operator", true],
      ["w1", "researcher", false],
    ]);
  });
});

describe("contextOf", () => {
  const scope = { contextTokens: 40_000, contextWindow: 400_000, modelKey: "gpt-sol" };

  it("跟随对话当前选择的模型：换模型后分母立即换成新模型的窗口（0052）", () => {
    useChatStore.setState({
      contextUsageByThread: {
        t1: {
          currentSegmentId: "segment-a",
          modeSignature: "agent:complex",
          currentSegment: { ...scope, cumulativeTokens: 40_000 },
          lifetime: { ...scope, cumulativeTokens: 40_000 },
        },
      },
    });
    useModelStore.setState({
      models: [
        { key: "gpt-sol", label: "GPT", displayName: "GPT", contextWindowTokens: 400_000 },
        { key: "sonnet", label: "Sonnet", displayName: "Sonnet", contextWindowTokens: 1_000_000 },
      ],
      selectedModelKey: "gpt-sol",
      modelByThread: { t1: "gpt-sol" },
    });
    expect(contextOf("t1")).toEqual({ used: 40_000, limit: 400_000 });

    useModelStore.getState().setThreadModel("t1", "sonnet");
    expect(contextOf("t1")).toEqual({ used: 40_000, limit: 1_000_000 });
    // 还没有用量记录的对话：used 为 0，分母按它会用的模型预估（没单独选过，跟当前默认 sonnet）。
    expect(contextOf("t-none")).toEqual({ used: 0, limit: 1_000_000 });
  });
});
