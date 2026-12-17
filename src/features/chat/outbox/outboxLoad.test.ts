/**
 * 打开对话取回「未发出」条目（Q-286-3）：上次运行留下的 pending 按历史判断——已有助手输出的
 * 静默删掉，没有的撤回孤立用户段并按 failed（应用退出前没确认送达）显示；同一对话只取一次。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { OUTBOX_INTERRUPTED_CODE, OUTBOX_STATUS } from "./constants";
import { loadThreadOutbox, resetOutboxLoadForTests, wasDelivered } from "./outboxLoad";
import { resetOutboxSendForTests } from "./outboxSend";
import { outboxItemsFor, resetOutboxStoreForTests, useOutboxStore } from "./outboxStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const scheduleSaveMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/chatPersistence")>()),
  scheduleSave: scheduleSaveMock,
}));

const THREAD_ID = "thread-load";

function segment(
  id: string,
  turnId: string,
  seqNo: number,
  role: ChatSegment["role"],
  segType: ChatSegment["segType"],
  content: string,
): ChatSegment {
  return { id, threadId: THREAD_ID, turnId, seqNo, createdAt: seqNo, role, segType, content };
}

function entry(id: string, status: string) {
  return {
    id,
    thread_id: THREAD_ID,
    options_json: JSON.stringify({ threadId: THREAD_ID, content: `text-${id}` }),
    draft_text: `text-${id}`,
    hints_json: null,
    quoted_text: null,
    status,
    last_error_code: status === OUTBOX_STATUS.FAILED ? "AGENT_OP_FAILED" : null,
    attempts: 0,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

function hostCalls(cmd: string) {
  return invokeCmdMock.mock.calls.filter(([name]) => name === cmd);
}

async function flushHostOps() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("loadThreadOutbox", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    scheduleSaveMock.mockReset();
    resetOutboxStoreForTests();
    resetOutboxSendForTests();
    resetOutboxLoadForTests();
    useChatStore.setState({
      ensureThreadHydrated: vi.fn().mockResolvedValue(undefined),
      segmentsByThread: {
        [THREAD_ID]: [
          segment("u-done", "t1", 1, "user", "user", "delivered"),
          segment("a-done", "t2", 2, "assistant", "assistant_final", "answer"),
          segment("u-lost", "t3", 3, "user", "user", "lost"),
          segment("a-lost", "t4", 4, "assistant", "assistant_final", ""),
        ],
      },
    });
  });

  it("用户段之后有助手输出才算已送达", () => {
    const segments = useChatStore.getState().segmentsByThread[THREAD_ID];
    expect(wasDelivered(segments, "u-done")).toBe(true);
    expect(wasDelivered(segments, "u-lost")).toBe(false);
    expect(wasDelivered(segments, "missing")).toBe(false);
  });

  it("旧 pending：已送达的静默删，未送达的撤回孤立用户段并按 failed 显示", async () => {
    invokeCmdMock.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === CMD.CHAT_OUTBOX_LIST
          ? [entry("u-done", OUTBOX_STATUS.PENDING), entry("u-lost", OUTBOX_STATUS.PENDING)]
          : undefined,
      ),
    );
    await loadThreadOutbox(THREAD_ID);
    await flushHostOps();

    const shown = outboxItemsFor(useOutboxStore.getState(), THREAD_ID);
    expect(shown.map((item) => [item.id, item.status, item.errorCode])).toEqual([
      ["u-lost", OUTBOX_STATUS.FAILED, OUTBOX_INTERRUPTED_CODE],
    ]);
    const kept = useChatStore.getState().segmentsByThread[THREAD_ID].map((seg) => seg.id);
    expect(kept).toEqual(["u-done", "a-done"]);
    expect(scheduleSaveMock).toHaveBeenCalledTimes(1);
    expect(hostCalls(CMD.CHAT_OUTBOX_DELETE).map(([, args]) => args.id)).toEqual(["u-done"]);
    expect(hostCalls(CMD.CHAT_OUTBOX_MARK_FAILED).map(([, args]) => args.errorCode)).toEqual([
      OUTBOX_INTERRUPTED_CODE,
    ]);
  });

  it("已是 failed 的直接显示、不动历史；同一对话只向宿主取一次", async () => {
    invokeCmdMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.CHAT_OUTBOX_LIST ? [entry("u-old", OUTBOX_STATUS.FAILED)] : null),
    );
    await loadThreadOutbox(THREAD_ID);
    await loadThreadOutbox(THREAD_ID);

    expect(outboxItemsFor(useOutboxStore.getState(), THREAD_ID).map((item) => item.id)).toEqual([
      "u-old",
    ]);
    expect(hostCalls(CMD.CHAT_OUTBOX_LIST)).toHaveLength(1);
    expect(scheduleSaveMock).not.toHaveBeenCalled();
  });
});
