import { describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";

vi.mock("../chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));

const {
  handleSubagentDialogState,
  markSubagentEnded,
  stateDialogPatch,
  steerSourceOfTurn,
  subagentRunTurnId,
} = await import("./streamSubagentDialog");
const { handleSubagentToolResult, handleSubagentToolStart } = await import("./streamSubagent");
const { livePhaseThisSession, resetSessionLiveForTests } =
  await import("../../features/subagent-dialog/sessionLive");

const SUB = "subagent-w1";

function ctx(workerId = "w1", phase?: string): StreamContext & { state: () => ChatState } {
  let state = {
    segmentsByThread: {},
    subagentTabs: {
      [SUB]: {
        threadId: SUB,
        parentThreadId: "p",
        workspaceUuid: null,
        title: "t",
        workerId,
        phase,
      },
    },
  } as unknown as ChatState;
  return {
    threadId: "p",
    assistantTurnId: "turn",
    get: () => state,
    set: (fn: unknown) => {
      const patch =
        typeof fn === "function" ? (fn as (s: ChatState) => Partial<ChatState>)(state) : fn;
      state = { ...state, ...(patch as Partial<ChatState>) };
    },
    scheduleSave: vi.fn(),
    state: () => state,
  } as unknown as StreamContext & { state: () => ChatState };
}

const steerFrame = (steerId: string) => ({
  worker_id: "w1",
  instance_thread_id: SUB,
  phase: "running",
  steer: { text: "只看 Rust", source: "user", steer_id: steerId },
});

describe("streamSubagentDialog", () => {
  it("把本次运行收到的 phase 记进存活集合，这一轮结束就删掉", () => {
    resetSessionLiveForTests();
    const c = ctx("w1", "running");
    const waiting = { worker_id: "w1", phase: "waiting", question: { question: "?" } };
    handleSubagentDialogState(waiting, c);
    expect(livePhaseThisSession("w1")).toBe("waiting");
    handleSubagentDialogState({ worker_id: "w1", phase: "queued", position: 1 }, c);
    expect(livePhaseThisSession("w1")).toBe("waiting");
    markSubagentEnded({ worker_id: "w1" }, c);
    expect(livePhaseThisSession("w1")).toBeUndefined();
    handleSubagentDialogState({ worker_id: "w1", phase: "idle", interactive: true }, c);
    markSubagentEnded({ worker_id: "w1" }, c);
    expect(livePhaseThisSession("w1")).toBe("idle");
    resetSessionLiveForTests();
  });

  it("提问 → 回答 → 空闲的 phase 补丁", () => {
    const question = { question_id: "q1", question: "保留吗？", options: ["是", 3] };
    expect(stateDialogPatch({ phase: "waiting", question })).toEqual({
      phase: "waiting",
      question: { questionId: "q1", question: "保留吗？", options: ["是"] },
    });
    expect(stateDialogPatch({ phase: "running", answer: { text: "是" } })).toEqual({
      phase: "running",
      question: undefined,
    });
    expect(stateDialogPatch({ phase: "idle", dialog: true, interactive: false })).toMatchObject({
      phase: "idle",
      dialog: true,
      interactive: false,
    });
    expect(stateDialogPatch({ phase: "queued", position: 2 })).toEqual({});
  });

  it("插话写成子线程里的用户段，之后的实况另起回合", () => {
    const c = ctx();
    const before = subagentRunTurnId(SUB, "w1");
    handleSubagentDialogState(steerFrame("s1"), c);
    const [segment] = c.state().segmentsByThread[SUB];
    expect(segment.role).toBe("user");
    expect(segment.content).toBe("只看 Rust");
    expect(steerSourceOfTurn(segment.turnId)).toBe("user");
    expect(subagentRunTurnId(SUB, "w1", c.state().segmentsByThread[SUB])).not.toBe(before);
    expect(steerSourceOfTurn(before)).toBeNull();
  });

  it("回放同一条插话只写一次，回合序号从已有段现算", () => {
    const c = ctx();
    handleSubagentDialogState(steerFrame("s1"), c);
    handleSubagentDialogState(steerFrame("s1"), c);
    handleSubagentDialogState(steerFrame("s2"), c);
    const turns = c.state().segmentsByThread[SUB].map((segment) => segment.turnId);
    expect(turns).toHaveLength(2);
    expect(new Set(turns).size).toBe(2);
    expect(subagentRunTurnId(SUB, "w1", c.state().segmentsByThread[SUB])).toMatch(/-run-2$/);
  });

  it("工具执行中到了插话，结果仍跟它的调用在同一回合", () => {
    const c = ctx();
    const tool = { worker_id: "w1", instance_thread_id: SUB, call_id: "c1", tool: "grep" };
    handleSubagentToolStart({ ...tool, input: "{}" }, c);
    handleSubagentDialogState(steerFrame("s1"), c);
    handleSubagentToolResult({ ...tool, output: "ok" }, c);
    const segments = c.state().segmentsByThread[SUB];
    const call = segments.find((segment) => segment.segType === "tool_call");
    const result = segments.find((segment) => segment.segType === "tool_result");
    expect(result?.turnId).toBe(call?.turnId);
  });

  it("重复的 worker_done 不把已挂起的实例降成只读；状态变了旧错误失效", () => {
    const c = ctx("w1", "running");
    c.set((s: ChatState) => ({
      subagentTabs: { [SUB]: { ...s.subagentTabs[SUB], dialogError: "not_idle" } },
    }));
    handleSubagentDialogState({ worker_id: "w1", instance_thread_id: SUB, phase: "idle" }, c);
    expect(c.state().subagentTabs[SUB].dialogError).toBeUndefined();
    markSubagentEnded({ worker_id: "w1", instance_thread_id: SUB }, c);
    expect(c.state().subagentTabs[SUB].phase).toBe("idle");
  });

  it("标签只认实例最近一轮：上一轮迟到的帧不改状态", () => {
    const c = ctx("w2", "running");
    handleSubagentDialogState({ worker_id: "w1", instance_thread_id: SUB, phase: "idle" }, c);
    expect(c.state().subagentTabs[SUB].phase).toBe("running");
    markSubagentEnded({ worker_id: "w2", instance_thread_id: SUB }, c);
    expect(c.state().subagentTabs[SUB].phase).toBe("ended");
  });
});
