import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { BackgroundThreadState, BackgroundWorkerSummary } from "./backgroundSubagentStore";
import {
  hasWakeRecord,
  isSleepLineCall,
  resolveSleepLine,
  type SleepLineInput,
} from "./sleepLineState";
import { SLEEP_JOB_KIND } from "./terminalBackground";

const THREAD = "thread-1";
const CALL_ID = "call-1";
const WAKE_AT = 1_800_000_000_000;
const SECOND = 1000;

function receipt(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    ok: true,
    status: "running",
    background: true,
    worker_id: CALL_ID,
    seconds: 300,
    reason: "看部署结果",
    wake_at: "15:07",
    wake_at_ms: WAKE_AT,
    ...extra,
  });
}

function sleepJob(workerId = CALL_ID): BackgroundWorkerSummary {
  return {
    worker_id: workerId,
    kind: SLEEP_JOB_KIND,
    shell_id: String(WAKE_AT),
    name: "sleep",
    title: "看部署结果",
    status: "running",
    started_at_ms: WAKE_AT - 300 * SECOND,
  };
}

const runningThread = (jobs: BackgroundWorkerSummary[]): BackgroundThreadState => ({
  running: jobs,
  undelivered: 0,
});

function input(extra: Partial<SleepLineInput> = {}): SleepLineInput {
  return {
    output: receipt(),
    turnEnded: true,
    toolCallId: CALL_ID,
    threadId: THREAD,
    thread: undefined,
    polled: true,
    woken: [],
    delivered: false,
    now: WAKE_AT - 60 * SECOND,
    ...extra,
  };
}

const phase = (extra: Partial<SleepLineInput> = {}) => resolveSleepLine(input(extra))?.phase;

describe("sleep 单行状态判定", () => {
  it("等待中：在跑名单里有它且没到点", () => {
    expect(phase({ thread: runningThread([sleepJob()]) })).toBe("waiting");
  });

  it("在跑名单里有它但已过点：算已唤醒（计时器已触发、正在送达）", () => {
    expect(phase({ thread: runningThread([sleepJob()]), now: WAKE_AT })).toBe("woke");
  });

  it("已唤醒：本会话内记过过点消失，或能找到唤醒送达记录", () => {
    expect(phase({ thread: runningThread([]), woken: [CALL_ID], now: WAKE_AT })).toBe("woke");
    expect(phase({ thread: runningThread([]), delivered: true, now: WAKE_AT })).toBe("woke");
  });

  it("已停止：轮询过本对话、不在名单里、也没有唤醒证据（过点前后都是）", () => {
    expect(phase({ thread: runningThread([]) })).toBe("stopped");
    expect(phase({ thread: undefined, polled: true, now: WAKE_AT + SECOND })).toBe("stopped");
  });

  it("设置失败：回执是结构化错误", () => {
    const output = JSON.stringify({ error: { code: "sleep_too_short", message: "最短 10 秒" } });
    expect(resolveSleepLine(input({ output }))).toEqual({ phase: "failed", message: "最短 10 秒" });
  });

  it("store 未加载（首轮轮询前）：没到点算等待中，过了点按时间算已唤醒", () => {
    expect(phase({ thread: undefined, polled: false })).toBe("waiting");
    expect(phase({ thread: undefined, polled: false, now: WAKE_AT })).toBe("woke");
  });

  it("没有对话 id：只按时间判断", () => {
    expect(phase({ threadId: null, polled: false })).toBe("waiting");
    expect(phase({ threadId: null, now: WAKE_AT })).toBe("woke");
  });

  it("worker_id 以回执为准；回执没有时退回 tool_call_id", () => {
    const other = { thread: runningThread([sleepJob("worker-x")]) };
    expect(phase({ ...other, output: receipt({ worker_id: "worker-x" }) })).toBe("waiting");
    expect(phase({ ...other, output: receipt() })).toBe("stopped");
    const noId = receipt({ worker_id: undefined });
    expect(phase({ thread: runningThread([sleepJob()]), output: noId })).toBe("waiting");
  });

  it("没有回执：本轮未结束显示「正在等待」，已结束或解析不了交回通用卡片", () => {
    expect(phase({ output: undefined, turnEnded: false })).toBe("pending");
    expect(resolveSleepLine(input({ output: undefined, turnEnded: true }))).toBeNull();
    expect(resolveSleepLine(input({ output: "Error running sleep: boom" }))).toBeNull();
    expect(isSleepLineCall({ toolName: "sleep" }, false)).toBe(true);
    expect(isSleepLineCall({ toolName: "sleep" }, true)).toBe(false);
    expect(isSleepLineCall({ toolName: "sleep", output: "not json" }, false)).toBe(false);
    expect(isSleepLineCall({ toolName: "terminal", output: receipt() }, false)).toBe(false);
  });
});

describe("唤醒送达记录", () => {
  const wakeText = (workerId: string) =>
    `[Background task results] ...\n\n### sleep "看部署结果" · done · took 5:00\nworker_id: ${workerId}\n\nbody`;
  const segment = (content: string, role: ChatSegment["role"] = "user") =>
    ({
      id: "s",
      threadId: THREAD,
      turnId: "t",
      seqNo: 1,
      createdAt: 0,
      role,
      segType: "user",
      content,
    }) as ChatSegment;

  it("按 worker_id 整行匹配系统轮正文，不误认前缀相同的 id", () => {
    expect(hasWakeRecord([segment(wakeText(CALL_ID))], CALL_ID)).toBe(true);
    expect(hasWakeRecord([segment(wakeText(`${CALL_ID}0`))], CALL_ID)).toBe(false);
    expect(hasWakeRecord([segment(wakeText(CALL_ID), "assistant")], CALL_ID)).toBe(false);
    expect(hasWakeRecord(undefined, CALL_ID)).toBe(false);
  });
});
