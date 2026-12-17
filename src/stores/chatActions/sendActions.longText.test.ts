import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());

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
vi.mock("./streamRecovery", () => ({
  attachStreamListener: vi.fn(() => new Promise<void>(() => {})),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));

import type { ChatSegment } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { initI18n } from "../../i18n";
import { attachStreamListener } from "./streamRecovery";
import { buildHistoryFromSegments } from "../historyAssembly";
import { useModelStore } from "../modelStore";
import { LONG_TEXT_EDGE, LONG_TEXT_THRESHOLD, buildLongTextModelContent } from "./longTextOffload";
import { createSendActions } from "./sendActions";

const SAVED = {
  id: "tf-1",
  stored_name: "tf-1.txt",
  stored_path: "C:/conv/t1/in/tf-1.txt",
  is_image: false,
  thumbnail_data_url: null,
};

function decodeBase64Utf8(data: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
}

function setup() {
  const state: any = {
    activeThreadId: "t1",
    segmentsByThread: { t1: [] },
    streamingByThread: {},
    statusTextByThread: {},
    threads: [{ id: "t1", title: "existing", createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  state.sendMessage = actions.sendMessage;
  const userSegment = (): ChatSegment | undefined =>
    state.segmentsByThread.t1.find((s: ChatSegment) => s.segType === "user");
  return { state, actions, userSegment };
}

describe("sendMessage long text offload", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmdMock.mockReset();
    invokeCmdMock.mockImplementation(async (cmd: string) =>
      cmd === CMD.CHAT_ATTACHMENT_SAVE_PASTE ? SAVED : undefined,
    );
    useModelStore.setState({
      models: [{ key: "chat-model", label: "Chat", displayName: "Chat" }],
      selectedModelKey: "chat-model",
    });
  });

  it("keeps the bubble as the full text and sends head/tail plus the saved file", async () => {
    const { actions, userSegment } = setup();
    const content = `开头😀${"中".repeat(LONG_TEXT_THRESHOLD)}结尾`;

    actions.sendMessage({ threadId: "t1", content, modelKey: "chat-model" });
    await vi.waitFor(() => expect(userSegment()).toBeDefined());

    const saveCall = invokeCmdMock.mock.calls.find(
      ([cmd]) => cmd === CMD.CHAT_ATTACHMENT_SAVE_PASTE,
    );
    expect(saveCall?.[1].threadId).toBe("t1");
    expect(saveCall?.[1].fileName).toMatch(/\.txt$/);
    expect(decodeBase64Utf8(saveCall?.[1].base64Data)).toBe(content);

    const user = userSegment()!;
    expect(user.content).toBe(content);
    const modelContent = user.metadata?.modelContent as string;
    expect(modelContent).toContain(`<file:tf-1|tf-1.txt|C:/conv/t1/in/tf-1.txt>`);
    expect(modelContent).toContain(`共 ${LONG_TEXT_THRESHOLD + 5} 字`);
    expect(modelContent).toContain("开头😀");
    expect(modelContent).toContain("结尾");
    expect(modelContent.length).toBeLessThan(1000);
  });

  it("sends short text unchanged without writing a file", () => {
    const { actions, userSegment } = setup();
    actions.sendMessage({ threadId: "t1", content: "短消息", modelKey: "chat-model" });

    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.CHAT_ATTACHMENT_SAVE_PASTE,
      expect.anything(),
    );
    expect(userSegment()?.content).toBe("短消息");
    expect(userSegment()?.metadata?.modelContent).toBeUndefined();
  });

  it("keeps a system wake intact, marks its origin and reports the saved user segment", async () => {
    const { actions, userSegment } = setup();
    const content = `【后台子代理结论送达】${"结".repeat(LONG_TEXT_THRESHOLD)}`;
    const onUserSegmentSaved = vi.fn();
    let firstFrame: (() => void) | undefined;
    // 命令要等整条流结束才返回；这里让它一直挂着，确认只能来自首帧。
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.AGENT_SEND_MESSAGE ? new Promise(() => {}) : Promise.resolve(undefined),
    );
    vi.mocked(attachStreamListener).mockImplementationOnce(async (_stream, _set, _get, onFirst) => {
      firstFrame = onFirst;
    });

    actions.sendMessage({
      threadId: "t1",
      content,
      modelKey: "chat-model",
      systemOrigin: "subagent_results",
      onUserSegmentSaved,
    });

    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.CHAT_ATTACHMENT_SAVE_PASTE,
      expect.anything(),
    );
    expect(userSegment()?.content).toBe(content);
    expect(userSegment()?.metadata?.systemOrigin).toBe("subagent_results");
    expect(userSegment()?.metadata?.modelContent).toBeUndefined();
    // 送达等 Host 登记本轮流（首帧）才结算，用户段写入时还不算。
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.anything()),
    );
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    firstFrame?.();
    expect(onUserSegmentSaved).toHaveBeenCalledTimes(1);
  });

  it("shows peer letters as display text and keeps them in metadata", () => {
    const { actions, userSegment } = setup();
    const peerMessages = [
      {
        id: "pm_1",
        chain_id: "c1",
        from_thread_id: "ta",
        from_title: "A",
        from_workspace_uuid: null,
        to_thread_id: "t1",
        in_reply_to: null,
        hop: 1,
        body: "你好",
        created_at_ms: 1,
      },
    ];

    actions.sendMessage({
      threadId: "t1",
      content: "<peer-message>你好</peer-message>",
      displayContent: "你好",
      modelKey: "chat-model",
      systemOrigin: "peer_message",
      peerMessages,
    });

    expect(userSegment()?.content).toBe("你好");
    expect(userSegment()?.metadata?.systemOrigin).toBe("peer_message");
    expect(userSegment()?.metadata?.peerMessages).toEqual(peerMessages);
  });

  it("falls back to the full text when saving the file fails", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.CHAT_ATTACHMENT_SAVE_PASTE) throw new Error("disk full");
      return undefined;
    });
    const { actions, userSegment } = setup();
    const content = "长".repeat(LONG_TEXT_THRESHOLD + 1);

    actions.sendMessage({ threadId: "t1", content, modelKey: "chat-model" });
    await vi.waitFor(() => expect(userSegment()).toBeDefined());

    expect(userSegment()?.content).toBe(content);
    expect(userSegment()?.metadata?.modelContent).toBeUndefined();
  });
});

describe("long text history", () => {
  it("uses the offloaded version for later rounds and localizes the notice", async () => {
    await initI18n("en-US");
    const content = "x".repeat(LONG_TEXT_THRESHOLD + 1);
    const modelContent = buildLongTextModelContent(content, {
      id: "tf-1",
      name: "tf-1.txt",
      path: "C:/in/tf-1.txt",
    });
    expect(modelContent).toContain(`${LONG_TEXT_THRESHOLD + 1} characters`);
    expect(modelContent).toContain(`First ${LONG_TEXT_EDGE} characters`);

    const segments: ChatSegment[] = [
      {
        id: "u1",
        threadId: "t1",
        turnId: "turn-user-1",
        seqNo: 1,
        createdAt: 1,
        role: "user",
        segType: "user",
        content,
        metadata: { modelContent },
      },
    ];
    const history = buildHistoryFromSegments(segments);
    expect(history[0].content).toBe(modelContent);
    await initI18n("zh-CN");
  });
});
