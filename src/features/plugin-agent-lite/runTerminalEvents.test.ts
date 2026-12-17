/**
 * 插件发起 Agent Lite 引擎：每一轮恰好一个终态（completed / failed / stopped / rejected，契约 §10 第 3 条），
 * 两条对话并行各发各的、只发给发起实例、运行态重置后不再发任何事件。
 * store 与宿主能力全部经 `liteHost`，这里整体换成 harness 里的假实现；`settleStream` 模拟 `handleStreamEnd`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SendMessageOptions } from "../../entities/chat/types";
import { DAB_ERROR_CODE } from "../../entities/errors";
import {
  SSE_AGENT_EVENT as E,
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../platform/events";

vi.mock("./liteHost", async () => ({
  liteHost: (await import("./pluginAgentLiteTestHarness")).fake.host,
}));

import {
  PLUGIN_AGENT_LITE_DELTA_INTERVAL_MS as DELTA_MS,
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PLUGIN_AGENT_LITE_ERROR_MESSAGE as MESSAGE,
} from "./constants";
import { useOwnedThreadsStore } from "./ownedThreadsStore";
import {
  ORIGIN,
  OTHER_ORIGIN,
  THREAD,
  TURN,
  fake,
  finishStream,
  phases,
  recordedEvents,
  resetFakeLiteHost,
  settleStream,
} from "./pluginAgentLiteTestHarness";
import { resetPluginAgentLiteRuntime } from "./runQueue";
import {
  OTHER_THREAD,
  deliver,
  feed,
  labels,
  lastEvent,
  reply,
  startRun,
  token,
} from "./runStreamTestKit";
import { stopPluginAgentLiteRun } from "./stopRun";

const TERMINAL_LABELS = new Set(["completed", "failed", "stopped", "rejected"]);

let uninstall: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  resetPluginAgentLiteRuntime();
  uninstall = resetFakeLiteHost();
  useOwnedThreadsStore.setState({ threads: {} });
});

afterEach(() => {
  uninstall();
  resetPluginAgentLiteRuntime();
  vi.useRealTimers();
});

/** 终态之后再来的帧与 store 变化都不能产生第二个终态。 */
function expectSingleTerminal(runId = "run-1"): void {
  feed({ type: SSE_TYPE_DONE });
  fake.notify();
  deliver(DELTA_MS * 5);
  const terminals = labels(runId).filter((item) => TERMINAL_LABELS.has(item.split(":")[0] ?? ""));
  expect(terminals).toHaveLength(1);
}

describe("终态：每一轮恰好一个", () => {
  it("正常结束：completed 带收尾后的本轮结论与主对话用量，先推完 delta", async () => {
    await startRun();
    feed(token("你好"));
    feed({ type: E.USAGE, call_tokens: 120, context_tokens: 900 });
    feed({ type: E.USAGE, role: "vision", call_tokens: 30 });
    feed({ type: E.WORKER_USAGE, worker_id: "w1", call_tokens: 999 });
    feed({ type: SSE_TYPE_DONE });
    settleStream(THREAD, [
      { turnId: "older-turn", segType: "assistant_final", content: "上一轮" },
      { turnId: TURN, segType: "thinking", content: "想一想" },
      reply("你好，"),
      { turnId: TURN, segType: "tool_call", content: "{}" },
      reply("结果如下", `${TURN}-run-1`),
    ]);
    deliver();
    // 「你好，」之后同一轮还有工具调用（旧数据没有迭代 id，按位置判），是进度话，不进 completed.text。
    expect(labels()).toEqual(["started", "delta:你好", "completed:结果如下"]);
    expect(lastEvent()).toMatchObject({ usage: { totalTokens: 150 } });
    expectSingleTerminal();
  });

  it.each([false, true])("completed.text 只取本轮结论（有审批卡：%s）", async (withApproval) => {
    await startRun();
    feed({ type: SSE_TYPE_DONE });
    const iteration = (id: string) => ({ modelIterationId: id });
    const metadata = { approvalId: "ap-1", status: "approved" };
    const approval = { turnId: TURN, segType: "tool_permission", content: "", metadata };
    settleStream(THREAD, [
      { ...reply("Now toggle to English."), ...iteration("it1") },
      ...(withApproval ? [approval] : []),
      { turnId: TURN, segType: "tool_call", content: "{}", ...iteration("it1") },
      { turnId: TURN, segType: "tool_result", content: "ok", ...iteration("it1") },
      { ...reply("完成"), ...iteration("it2") },
    ]);
    deliver();
    expect(labels()).toEqual(["started", "completed:完成"]);
  });

  it("只差记账没落账的错误帧：completed", async () => {
    await startRun();
    feed({
      type: SSE_TYPE_ERROR,
      code: DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE,
      message: "usage accounting unavailable",
    });
    settleStream(THREAD, [reply("完整的回答")]);
    deliver();
    expect(labels()).toEqual(["started", "completed:完整的回答"]);
    expectSingleTerminal();
  });

  it("其余错误：failed，固定种类与说明，不带上游原文和错误码", async () => {
    await startRun();
    feed({ type: SSE_TYPE_ERROR, code: "UPSTREAM_TIMEOUT", message: "upstream FAKE-MARKER-1" });
    settleStream(THREAD, []);
    deliver();
    expect(labels()).toEqual(["started", "failed"]);
    expect(lastEvent()).toEqual({
      runId: "run-1",
      threadId: THREAD,
      phase: "failed",
      kind: KIND.RUN_FAILED,
      message: MESSAGE.RUN_FAILED,
      details: {},
    });
    expect(JSON.stringify(recordedEvents)).not.toMatch(/FAKE-MARKER-1|UPSTREAM_TIMEOUT/);
    expectSingleTerminal();
  });

  it("用户停止（aborted）：stopped", async () => {
    await startRun();
    feed({ type: SSE_TYPE_DONE, [SSE_REASON_FIELD]: SSE_REASON_ABORTED });
    settleStream(THREAD, [reply("半截")]);
    deliver();
    expect(labels()).toEqual(["started", "stopped"]);
    expectSingleTerminal();
  });

  it("用户撤回这一轮（帧全被丢、没有终止帧）：stopped，攒着的 delta 先推", async () => {
    await startRun();
    feed(token("说到一半"));
    finishStream(THREAD);
    deliver();
    expect(labels()).toEqual(["started", "delta:说到一半", "stopped"]);
    expectSingleTerminal();
  });

  it("插件自己停的：之后到的 aborted 终止帧不再发第二个终态", async () => {
    await startRun();
    feed(token("写着写着"));
    expect(stopPluginAgentLiteRun(ORIGIN, THREAD)).toEqual({ stopped: true });
    feed(token("停之前已在路上的"));
    feed({ type: SSE_TYPE_DONE, [SSE_REASON_FIELD]: SSE_REASON_ABORTED });
    settleStream(THREAD, [reply("写着写着")]);
    deliver(DELTA_MS * 5);
    expect(labels()).toEqual(["started", "delta:写着写着", "stopped"]);
    expectSingleTerminal();
  });

  it("旧流迟到的终止帧不算这一轮的结束", async () => {
    await startRun();
    feed({ type: SSE_TYPE_DONE });
    settleStream(THREAD, [reply("第一轮")]);
    await startRun();
    feed({ type: SSE_TYPE_ERROR, code: "LATE" }, THREAD, "stream-1");
    feed({ type: SSE_TYPE_DONE }, THREAD, "stream-old");
    deliver(DELTA_MS * 5);
    expect(labels("run-2")).toEqual(["started"]);
    feed({ type: SSE_TYPE_DONE });
    settleStream(THREAD, [reply("第一轮", "turn-1"), reply("第二轮")]);
    deliver();
    expect(labels("run-1")).toEqual(["started", "completed:第一轮"]);
    expect(labels("run-2")).toEqual(["started", "completed:第二轮"]);
  });

  it("终止帧先于受理（本流首帧就是受理确认点）：started 之后按序放出", async () => {
    fake.state.chat.sendMessage.mockImplementationOnce((options: SendMessageOptions) => {
      const threadId = options.threadId ?? "";
      fake.state.chat.streamingByThread[threadId] = { turnId: TURN, streamId: "stream-fast" };
      fake.notify();
      feed(token("快"), threadId);
      feed({ type: E.TOOL_START, tool: "file_read", call_id: "c1" }, threadId);
      feed({ type: SSE_TYPE_DONE }, threadId);
      settleStream(threadId, [reply("快")]);
      options.onUserSegmentSaved?.("seg-user");
    });
    await startRun();
    deliver();
    expect(labels()).toEqual(["started", "delta:快", "tool:file_read:started", "completed:快"]);
    expectSingleTerminal();
  });
});

describe("并行、实例与重置", () => {
  it("两条对话并行各发各的，事件只发给发起这一轮的实例", async () => {
    const first = await startRun(THREAD, ORIGIN);
    const second = await startRun(OTHER_THREAD, OTHER_ORIGIN);
    feed(token("甲"), THREAD);
    feed(token("乙"), OTHER_THREAD);
    deliver(DELTA_MS);
    feed({ type: SSE_TYPE_DONE }, OTHER_THREAD);
    settleStream(OTHER_THREAD, [reply("乙的回答")]);
    feed({ type: SSE_TYPE_DONE }, THREAD);
    settleStream(THREAD, [reply("甲的回答")]);
    deliver();
    expect(labels(first)).toEqual(["started", "delta:甲", "completed:甲的回答"]);
    expect(labels(second)).toEqual(["started", "delta:乙", "completed:乙的回答"]);
    for (const { instanceId, event } of recordedEvents) {
      expect(instanceId).toBe(event.runId === first ? ORIGIN.instanceId : OTHER_ORIGIN.instanceId);
      expect(event.threadId).toBe(event.runId === first ? THREAD : OTHER_THREAD);
    }
  });

  it("运行态重置（登出 / 切账号）：定时器已清，之后不发任何事件", async () => {
    await startRun();
    deliver();
    feed({ type: E.TOOL_START, tool: "file_read", call_id: "c1" });
    feed(token("没推出去的"));
    resetPluginAgentLiteRuntime();
    expect(vi.getTimerCount()).toBe(0);
    feed(token("重置后的"));
    feed({ type: SSE_TYPE_DONE });
    settleStream(THREAD, [reply("重置后的")]);
    deliver(DELTA_MS * 5);
    expect(phases()).toEqual(["run-1:started"]);
  });
});
