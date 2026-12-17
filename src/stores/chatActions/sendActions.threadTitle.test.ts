import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const generateTitleMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: class CommandError extends Error {
    static is(): boolean {
      return false;
    }
  },
}));
vi.mock("../chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("./sendDispatch", () => ({
  dispatchAgentMessage: vi.fn(),
}));
vi.mock("./threadTitle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./threadTitle")>()),
  generateThreadTitleFromFirstMessage: generateTitleMock,
}));

import { CMD } from "../../platform/commands";
import { SYSTEM_ORIGIN_PEER_MESSAGE } from "../../features/peer-inbox/constants";
import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";
import { DEFAULT_THREAD_TITLE } from "./threadConstants";

const MODEL_KEY = "chat-model";
const GENERATED_TITLE = "模型生成的标题";

function stateWith(threadId: string, title: string): any {
  return {
    activeThreadId: threadId,
    segmentsByThread: { [threadId]: [] },
    hydratedRevisionByThread: {},
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    threads: [{ id: threadId, title, createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
  };
}

function sendFirst(state: any, threadId: string, extra: Record<string, unknown> = {}): void {
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  createSendActions(set, () => state).sendMessage({
    threadId,
    content: "帮我查一下 MCP 的安装方式。后面再说",
    modelKey: MODEL_KEY,
    ...extra,
  });
}

const titleUpdates = () =>
  invokeCmdMock.mock.calls.filter(
    ([cmd, args]) => cmd === CMD.THREAD_UPDATE && args?.request?.title !== undefined,
  );

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("sendMessage 首条消息自动命名", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    generateTitleMock.mockReset();
    generateTitleMock.mockResolvedValue(GENERATED_TITLE);
    useModelStore.setState({
      models: [{ key: MODEL_KEY, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL_KEY,
    });
  });

  it("Agent 新建的对话首信投递后保留给定标题，不改名也不生成标题", async () => {
    const threadId = "thread-created-w3";
    const state = stateWith(threadId, "W3 Agent安装MCP");

    sendFirst(state, threadId, {
      systemOrigin: SYSTEM_ORIGIN_PEER_MESSAGE,
      displayContent: "来信",
    });
    await flushMicrotasks();

    expect(state.segmentsByThread[threadId].some((s: any) => s.role === "user")).toBe(true);
    expect(state.threads[0].title).toBe("W3 Agent安装MCP");
    expect(titleUpdates()).toEqual([]);
    expect(generateTitleMock).not.toHaveBeenCalled();
  });

  it("默认标题的新对话首条消息照旧兜底命名并生成模型标题", async () => {
    const threadId = "thread-default-title";
    const state = stateWith(threadId, DEFAULT_THREAD_TITLE);

    sendFirst(state, threadId);
    await flushMicrotasks();

    expect(generateTitleMock).toHaveBeenCalledTimes(1);
    expect(titleUpdates().map(([, args]) => args.request.title)).toEqual([
      "帮我查一下MCP的安装方式",
      GENERATED_TITLE,
    ]);
    expect(state.threads[0].title).toBe(GENERATED_TITLE);
  });

  it("手动改过名的对话首条消息不覆盖标题", async () => {
    const threadId = "thread-renamed";
    const state = stateWith(threadId, "我的调研");

    sendFirst(state, threadId);
    await flushMicrotasks();

    expect(state.threads[0].title).toBe("我的调研");
    expect(titleUpdates()).toEqual([]);
    expect(generateTitleMock).not.toHaveBeenCalled();
  });
});
