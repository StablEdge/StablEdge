import { beforeEach, describe, expect, it, vi } from "vitest";
import { singleChunk } from "../threadChunkFixture";
import { CMD } from "../../platform/commands";
import { handleSubagentSpawned, handleSubagentToken } from "./streamSubagent";
import { handleSubagentDialogState } from "./streamSubagentDialog";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";
import {
  isThreadHydrated,
  markThreadHydrated,
  markThreadReleased,
  resetThreadHydration,
  revokeThreadHydration,
  takeThreadReleased,
} from "../chatHydrationGate";

const invokeCmdMock = vi.fn((..._args: unknown[]) => Promise.resolve({} as unknown));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
  CommandError: { is: () => false },
}));

const SUB_TID = "subagent-w1";
const TASK_TURN = `${SUB_TID}-w1-task`;
const RUN_TURN = `${SUB_TID}-w1-run`;

const persisted = [
  {
    id: "db-task",
    threadId: SUB_TID,
    turnId: TASK_TURN,
    seqNo: 1,
    role: "user",
    segType: "user",
    content: "完整任务",
    createdAt: 1,
  },
  {
    id: "db-answer",
    threadId: SUB_TID,
    turnId: RUN_TURN,
    seqNo: 2,
    role: "assistant",
    segType: "assistant_final",
    content: "已落盘的报告",
    createdAt: 2,
  },
];

function createCtx() {
  const state = {
    segmentsByThread: {},
    subagentTabs: {
      [SUB_TID]: {
        threadId: SUB_TID,
        parentThreadId: "thread-1",
        workspaceUuid: null,
        title: "sub",
        workerId: "w1",
        phase: "idle",
      },
    },
  } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    const partial = typeof updater === "function" ? updater(state) : updater;
    Object.assign(state, partial);
  });
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-a",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

/** 模拟 releaseThreadHistory 之后的状态：全量段已删、放行已撤、记了「已释放」。 */
function simulateReleased() {
  markThreadHydrated(SUB_TID, 7);
  revokeThreadHydration(SUB_TID);
  markThreadReleased(SUB_TID);
}

beforeEach(() => {
  resetThreadHydration();
  invokeCmdMock.mockReset();
  invokeCmdMock.mockImplementation((cmd: unknown) =>
    Promise.resolve(cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK ? singleChunk(persisted, 7) : {}),
  );
});

describe("已释放的子代理线程再收到帧", () => {
  it("先读回库里的历史并入，再放行保存（不会用这几帧覆盖历史）", async () => {
    simulateReleased();
    const { state, ctx } = createCtx();

    handleSubagentToken({ worker_id: "w1", content: "续聊输出" }, ctx);
    expect(isThreadHydrated(SUB_TID)).toBe(false);

    await vi.waitFor(() => expect(isThreadHydrated(SUB_TID)).toBe(true));
    const contents = state.segmentsByThread[SUB_TID].map((segment) => segment.content);
    expect(contents).toEqual(["完整任务", "已落盘的报告", "续聊输出"]);
    expect(ctx.scheduleSave).toHaveBeenCalledWith(SUB_TID, state.segmentsByThread[SUB_TID]);
    expect(takeThreadReleased(SUB_TID)).toBe(false);
  });

  it("同一 worker 的 spawned 重放：读回历史，task 不重复", async () => {
    simulateReleased();
    const { state, ctx } = createCtx();

    handleSubagentSpawned({ worker_id: "w1", task: "完整任务" }, ctx);

    await vi.waitFor(() => expect(isThreadHydrated(SUB_TID)).toBe(true));
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD_CHUNK, {
      threadId: SUB_TID,
      afterOrd: null,
    });
    const users = state.segmentsByThread[SUB_TID].filter((segment) => segment.role === "user");
    expect(users).toHaveLength(1);
    expect(users[0].id).toBe("db-task");
  });

  it("插话帧同样先读回历史", async () => {
    simulateReleased();
    const { state, ctx } = createCtx();

    handleSubagentDialogState(
      { worker_id: "w1", steer: { text: "补充一句", source: "user", steer_id: "s1" } },
      ctx,
    );

    await vi.waitFor(() => expect(isThreadHydrated(SUB_TID)).toBe(true));
    const contents = state.segmentsByThread[SUB_TID].map((segment) => segment.content);
    expect(contents.slice(0, 2)).toEqual(["完整任务", "已落盘的报告"]);
    expect(contents).toContain("补充一句");
  });

  it("读回失败时保持未放行，宁可不存也不覆盖", async () => {
    simulateReleased();
    invokeCmdMock.mockImplementation((cmd: unknown) =>
      cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK
        ? Promise.reject(new Error("db"))
        : Promise.resolve({}),
    );
    const { ctx } = createCtx();

    handleSubagentToken({ worker_id: "w1", content: "x" }, ctx);

    await vi.waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD_CHUNK, {
        threadId: SUB_TID,
        afterOrd: null,
      }),
    );
    await Promise.resolve();
    expect(isThreadHydrated(SUB_TID)).toBe(false);
    expect(ctx.scheduleSave).not.toHaveBeenCalled();
  });

  it("没释放过的线程不读库", () => {
    const { ctx } = createCtx();
    markThreadHydrated(SUB_TID, 7);
    handleSubagentToken({ worker_id: "w1", content: "x" }, ctx);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD, expect.anything());
    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.THREAD_MESSAGES_LOAD_CHUNK,
      expect.anything(),
    );
  });
});
