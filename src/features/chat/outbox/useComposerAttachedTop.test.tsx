// @vitest-environment jsdom
/**
 * 输入框上沿的「未发出」条（Q-286-3）：只显示 failed；重发删旧条后按原参数直接发送、
 * 编辑回填输入框、删除只删条目；生成中不能重发；都没有时不占上沿。
 */
import { fireEvent, render, renderHook } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { useChatStore } from "../../../stores/chatStore";
import type { QueuedMessagesControls } from "../queue/useQueuedMessages";
import { OUTBOX_STATUS } from "./constants";
import { resetOutboxSendForTests } from "./outboxSend";
import {
  outboxItemsFor,
  resetOutboxStoreForTests,
  useOutboxStore,
  type OutboxItem,
} from "./outboxStore";
import { useComposerAttachedTop } from "./useComposerAttachedTop";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("./outboxLoad", () => ({ loadThreadOutbox: vi.fn() }));
vi.mock("../../plugin-workspace/agentBindings", () => ({
  withPluginBindings: <T,>(options: T) => options,
}));

const THREAD_ID = "thread-unsent";
const NO_QUEUE = {} as QueuedMessagesControls;

function item(id: string, status: OutboxItem["status"]): OutboxItem {
  return {
    id,
    threadId: THREAD_ID,
    options: { threadId: THREAD_ID, content: `body-${id}`, explicitSkills: ["writer"] },
    draftText: `body-${id}`,
    hints: { skills: ["writer"] },
    status,
    errorCode: ERROR_CODE.AGENT_OP_FAILED,
    createdAtMs: 1,
  };
}

function mount(fillInput = vi.fn()) {
  const { result } = renderHook(() => useComposerAttachedTop(THREAD_ID, NO_QUEUE, fillInput));
  return { view: render(<>{result.current}</>), node: result.current, fillInput };
}

/** 宿主删除挂在按条目排队的微任务链上（`outboxSend.chainHostOp`），等一个宏任务让整条链跑完。 */
async function flushHostOps() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function remainingIds() {
  return outboxItemsFor(useOutboxStore.getState(), THREAD_ID).map((entry) => entry.id);
}

describe("useComposerAttachedTop", () => {
  const sendMessage = vi.fn();

  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    sendMessage.mockReset();
    resetOutboxStoreForTests();
    resetOutboxSendForTests();
    useChatStore.setState({ sendMessage, streamingByThread: {} });
  });

  it("没有失败条目也没有排队时不占上沿；pending 不显示", () => {
    useOutboxStore.getState().upsert(item("pending", OUTBOX_STATUS.PENDING));
    expect(mount().node).toBeUndefined();
  });

  it("重发：删旧条目后按原参数走一次输入框直接发送", async () => {
    useOutboxStore.getState().upsert(item("a", OUTBOX_STATUS.FAILED));
    const { view } = mount();
    expect(view.getByTestId("unsent-row").dataset.errorCode).toBe(ERROR_CODE.AGENT_OP_FAILED);
    fireEvent.click(view.getByTestId("unsent-resend"));
    expect(remainingIds()).toEqual([]);
    expect(sendMessage).toHaveBeenCalledWith({
      threadId: THREAD_ID,
      content: "body-a",
      explicitSkills: ["writer"],
      outbox: true,
    });
    await flushHostOps();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.CHAT_OUTBOX_DELETE, {
      id: "a",
      scopeToken: expect.anything(),
    });
  });

  it("编辑回填原文与 chip 后删条目；删除只删条目", () => {
    useOutboxStore.getState().upsert(item("a", OUTBOX_STATUS.FAILED));
    useOutboxStore.getState().upsert(item("b", OUTBOX_STATUS.FAILED));
    const { view, fillInput } = mount();
    const [editA] = view.getAllByTestId("unsent-edit");
    fireEvent.click(editA);
    expect(fillInput).toHaveBeenCalledWith("body-a", { skills: ["writer"] });
    const [, removeB] = view.getAllByTestId("unsent-remove");
    fireEvent.click(removeB);
    expect(remainingIds()).toEqual([]);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("本对话生成中时重发按钮不可用", () => {
    useOutboxStore.getState().upsert(item("a", OUTBOX_STATUS.FAILED));
    useChatStore.setState({
      streamingByThread: { [THREAD_ID]: { streamId: "s", turnId: "t" } },
    });
    const { view } = mount();
    expect(view.getByTestId("unsent-resend")).toHaveProperty("disabled", true);
  });
});
