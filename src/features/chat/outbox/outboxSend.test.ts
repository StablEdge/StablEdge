/**
 * 发送链路接 outbox（Q-286-3）：只接输入框直接发送；送达即删、确认前失败转 failed 并停住队列；
 * 宿主写入按条目顺序执行，写失败不影响内存条目。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEND_REJECT_REASON } from "../../../entities/chat/segmentTypes";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { OUTBOX_STATUS, outboxReasonKey } from "./constants";
import { discardOutboxItem, outboxSettlement, resetOutboxSendForTests } from "./outboxSend";
import { outboxItemsFor, resetOutboxStoreForTests, useOutboxStore } from "./outboxStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

const THREAD_ID = "thread-outbox";
const SEGMENT = { id: "seg-user-1", metadata: { explicitSkills: ["writer"] } };

function items() {
  return outboxItemsFor(useOutboxStore.getState(), THREAD_ID);
}

function commands() {
  return invokeCmdMock.mock.calls.map(([cmd]) => cmd);
}

/** 宿主写入挂在微任务链上，等一个宏任务让整条链跑完。 */
async function flushHostOps() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("outboxSettlement", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
    resetOutboxStoreForTests();
    resetOutboxSendForTests();
    useQueuedMessageStore.setState({ queueByThread: {}, pausedByThread: {} });
  });

  it("不是输入框直接发送或没有本轮用户段时原样返回回调、不写 outbox", () => {
    const onRejected = vi.fn();
    const plain = outboxSettlement(THREAD_ID, SEGMENT, { content: "hi", onRejected }, false);
    const rerun = outboxSettlement(THREAD_ID, SEGMENT, { content: "hi", outbox: true }, true);
    expect(plain.onRejected).toBe(onRejected);
    expect(rerun.onRejected).toBeUndefined();
    expect(items()).toEqual([]);
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("派发前写 pending，宿主确认送达后先 put 再 delete，内存条目随即移除", async () => {
    const saved = vi.fn();
    const settlement = outboxSettlement(
      THREAD_ID,
      SEGMENT,
      { threadId: THREAD_ID, content: "hello", outbox: true, onUserSegmentSaved: saved },
      false,
    );
    expect(items()).toHaveLength(1);
    expect(items()[0].status).toBe(OUTBOX_STATUS.PENDING);
    await flushHostOps();
    const [, putArgs] = invokeCmdMock.mock.calls[0] ?? [];
    expect(putArgs.entry.id).toBe(SEGMENT.id);
    expect(JSON.parse(putArgs.entry.options_json)).not.toHaveProperty("outbox");
    expect(JSON.parse(putArgs.entry.hints_json)).toEqual({ skills: ["writer"] });

    settlement.onUserSegmentSaved?.(SEGMENT.id);
    expect(saved).toHaveBeenCalledWith(SEGMENT.id);
    expect(items()).toEqual([]);
    await flushHostOps();
    expect(commands()).toEqual([CMD.CHAT_OUTBOX_PUT, CMD.CHAT_OUTBOX_DELETE]);
  });

  it("撞流被拒转 failed、记撞流码，并停住该对话的排队消息", async () => {
    useQueuedMessageStore.setState({
      queueByThread: { [THREAD_ID]: [{ id: "q1", options: { content: "later" } }] },
    });
    const settlement = outboxSettlement(
      THREAD_ID,
      SEGMENT,
      { content: "hello", outbox: true },
      false,
    );
    settlement.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE);
    expect(items()[0]).toMatchObject({
      status: OUTBOX_STATUS.FAILED,
      errorCode: ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE,
    });
    expect(outboxReasonKey(items()[0].errorCode)).toBe("outbox.reason.busy");
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD_ID]).toBe(true);
    await flushHostOps();
    expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.CHAT_OUTBOX_MARK_FAILED, {
      id: SEGMENT.id,
      errorCode: ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE,
      scopeToken: expect.anything(),
    });
  });

  it("后台服务不可达按宿主码转 failed；宿主写入失败只记日志，内存条目照样显示", async () => {
    invokeCmdMock.mockRejectedValue(new Error("host down"));
    const settlement = outboxSettlement(
      THREAD_ID,
      SEGMENT,
      { content: "hello", outbox: true },
      false,
    );
    settlement.onRejected?.(undefined, ERROR_CODE.AGENT_OP_FAILED);
    await flushHostOps();
    expect(items()).toHaveLength(1);
    expect(outboxReasonKey(items()[0].errorCode)).toBe("outbox.reason.offline");
    expect(commands()).toEqual([CMD.CHAT_OUTBOX_PUT, CMD.CHAT_OUTBOX_MARK_FAILED]);
  });

  it("超过大小上限不落库，发送回调照常；失败时本次运行里仍能看到「未发出」", async () => {
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.CHAT_OUTBOX_PUT
        ? Promise.reject({ code: ERROR_CODE.CHAT_OUTBOX_TOO_LARGE, message: "too large" })
        : Promise.resolve(undefined),
    );
    const rejected = vi.fn();
    const settlement = outboxSettlement(
      THREAD_ID,
      SEGMENT,
      { content: "x".repeat(64), outbox: true, onRejected: rejected },
      false,
    );
    await flushHostOps();
    settlement.onRejected?.(undefined, ERROR_CODE.SIDECAR_OP_FAILED);
    expect(rejected).toHaveBeenCalledWith(undefined, ERROR_CODE.SIDECAR_OP_FAILED);
    expect(items()[0]?.status).toBe(OUTBOX_STATUS.FAILED);
  });

  it("丢弃条目内存立即移除，宿主删除排在未完成的 put 之后", async () => {
    let finishPut: () => void = () => undefined;
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.CHAT_OUTBOX_PUT
        ? new Promise<void>((resolve) => {
            finishPut = resolve;
          })
        : Promise.resolve(undefined),
    );
    outboxSettlement(THREAD_ID, SEGMENT, { content: "hello", outbox: true }, false);
    const done = discardOutboxItem({ id: SEGMENT.id, threadId: THREAD_ID });
    expect(items()).toEqual([]);
    await flushHostOps();
    expect(commands()).toEqual([CMD.CHAT_OUTBOX_PUT]);
    finishPut();
    await done;
    expect(commands()).toEqual([CMD.CHAT_OUTBOX_PUT, CMD.CHAT_OUTBOX_DELETE]);
  });
});
