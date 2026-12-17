/**
 * Q486：手机端对「插话中」的排队项改 / 删一律回 `rejected`，与桌面锁定一致。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({}), subscribe: () => () => undefined },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({
  withPluginBindings: (options: unknown) => options,
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => (id === "t1" ? { id } : undefined),
  queuedFor: () => null,
  FILE_MARKER_GLOBAL_RE: /<file:[^|<>]+\|[^|<>]+\|[^<>]*>/g,
}));

import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { ACK } from "./bridgeAck";
import { STEERING_LOCKED_REASON, handleQueue, resetQueueForTest } from "./bridgeQueue";

const THREAD = "t1";
const STEER_TEXT = "顺便把端口改成 8080";

const queue = () => useQueuedMessageStore.getState().queueByThread[THREAD] ?? [];

beforeEach(() => {
  resetQueueForTest();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useQueuedMessageStore.getState().enqueue(THREAD, { threadId: THREAD, content: STEER_TEXT });
  useQueuedMessageStore.getState().setSteering(THREAD, queue()[0].id, true);
});

describe("queue.edit / queue.remove on a steering item", () => {
  it("rejects edit and keeps the original text", async () => {
    const id = queue()[0].id;
    expect(
      await handleQueue("queue.edit", { conversation_id: THREAD, id, text: "改掉" }),
    ).toMatchObject({ ok: false, code: ACK.REJECTED, message: STEERING_LOCKED_REASON });
    expect(queue().map((item) => item.options.content)).toEqual([STEER_TEXT]);
  });

  it("rejects remove and keeps the item steering", async () => {
    const id = queue()[0].id;
    expect(await handleQueue("queue.remove", { conversation_id: THREAD, id })).toMatchObject({
      ok: false,
      code: ACK.REJECTED,
      message: STEERING_LOCKED_REASON,
    });
    expect(queue().map((item) => item.id)).toEqual([id]);
    expect(useQueuedMessageStore.getState().steeringByThread[THREAD]?.[id]).toBe(true);
  });
});
