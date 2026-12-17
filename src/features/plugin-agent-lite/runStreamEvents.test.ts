/**
 * 插件发起 Agent Lite 引擎：流式帧 → `agent.lite.run` 的 delta / tool / waiting（终态见
 * `runTerminalEvents.test.ts`）。store 与宿主能力全部经 `liteHost`，这里整体换成 harness 里的假实现；
 * 帧直接喂给分发入口的挂点。用假定时器控制 delta 的合并间隔与事件派发。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SSE_AGENT_EVENT as E, SSE_TYPE_DONE } from "../../platform/events";

vi.mock("./liteHost", async () => ({
  liteHost: (await import("./pluginAgentLiteTestHarness")).fake.host,
}));

import { PLUGIN_AGENT_LITE_DELTA_INTERVAL_MS as DELTA_MS } from "./constants";
import { useOwnedThreadsStore } from "./ownedThreadsStore";
import {
  THREAD,
  USER_STREAM,
  fake,
  finishStream,
  frameContext,
  recordedEvents,
  resetFakeLiteHost,
  settleStream,
} from "./pluginAgentLiteTestHarness";
import { observePluginAgentLiteFrame } from "./runFrameObserver";
import { resetPluginAgentLiteRuntime } from "./runQueue";
import { deliver, feed, labels, lastEvent, reply, startRun, token } from "./runStreamTestKit";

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

describe("delta / tool / waiting", () => {
  it("没有插件运行时挂点直接返回：不建定时器、不发事件", () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    feed(token("用户自己的回答"));
    feed({ type: E.TOOL_START, tool: "file_read", call_id: "c1" });
    feed({ type: SSE_TYPE_DONE });
    const noStream = { ...frameContext(), streamId: undefined };
    observePluginAgentLiteFrame(token("没有 stream id"), noStream);
    expect(vi.getTimerCount()).toBe(0);
    finishStream(THREAD);
    deliver(DELTA_MS * 5);
    expect(recordedEvents).toEqual([]);
  });

  it("正文按固定间隔合并成一条 delta", async () => {
    await startRun();
    feed(token("你"));
    feed(token("好"));
    deliver(DELTA_MS - 1);
    expect(labels()).toEqual(["started"]);
    // 到间隔时合并好的 delta 才交给事件出口，出口在下一个宏任务派发，所以要再推进一次。
    deliver(1);
    deliver();
    expect(labels()).toEqual(["started", "delta:你好"]);
    feed(token("！"));
    deliver(DELTA_MS - 1);
    expect(labels()).toEqual(["started", "delta:你好"]);
    deliver(1);
    deliver();
    expect(labels()).toEqual(["started", "delta:你好", "delta:！"]);
  });

  it("tool / waiting 之前先把攒着的 delta 推出去", async () => {
    await startRun();
    feed(token("先看一下"));
    feed({ type: E.TOOL_START, tool: "file_read", call_id: "c1", input: '{"path":"a"}' });
    feed(token("要改文件"));
    feed({ type: E.TOOL_PERMISSION_REQUEST, approval_id: "a1", tool_name: "file_write" });
    deliver();
    expect(labels()).toEqual([
      "started",
      "delta:先看一下",
      "tool:file_read:started",
      "delta:要改文件",
      "waiting:approval",
    ]);
  });

  it("思考与子代理的帧不产生事件，子代理用量不计入", async () => {
    await startRun();
    feed({ type: E.THINKING, content: "想一想" });
    feed({ type: E.WORKER_TOKEN, worker_id: "w1", content: "子代理的话" });
    feed({ type: E.WORKER_THINKING, worker_id: "w1", content: "子代理在想" });
    feed({ type: E.WORKER_TOOL_START, worker_id: "w1", tool: "web_search", call_id: "w-c1" });
    feed({ type: E.WORKER_TOOL_RESULT, worker_id: "w1", tool: "web_search", call_id: "w-c1" });
    feed({ type: E.WORKER_USAGE, worker_id: "w1", call_tokens: 999 });
    deliver(DELTA_MS * 5);
    expect(labels()).toEqual(["started"]);
    feed({ type: SSE_TYPE_DONE });
    settleStream(THREAD, [reply("好了")]);
    deliver();
    expect(labels()).toEqual(["started", "completed:好了"]);
    expect(lastEvent()).not.toHaveProperty("usage");
  });

  it("撤回：已推出去的不补发更正，没推出去的丢掉", async () => {
    await startRun();
    feed(token("草稿", "it-1"));
    deliver(DELTA_MS);
    feed(token("又写了半句", "it-1"));
    feed({ type: E.TOKEN_RETRACT, model_iteration_id: "it-1" });
    feed(token("定稿", "it-2"));
    deliver(DELTA_MS);
    deliver();
    expect(labels()).toEqual(["started", "delta:草稿", "delta:定稿"]);
  });

  it("工具成功与失败：只给工具名，失败按工具卡的判法", async () => {
    await startRun();
    feed({ type: E.TOOL_START, tool: "file_read", call_id: "c1", input: '{"path":"a"}' });
    feed({ type: E.TOOL_RESULT, tool: "file_read", call_id: "c1", output: "文件内容" });
    feed({ type: E.TOOL_START, tool: "terminal", call_id: "c2" });
    feed({ type: E.TOOL_RESULT, tool: "terminal", call_id: "c2", output: '{"error":"denied"}' });
    feed({ type: E.TOOL_DELTA, call_id: "c3", name: "web_search", args: "{" });
    feed({ type: E.TOOL_START, call_id: "c3" });
    feed({ type: E.TOOL_RESULT, call_id: "c3", output: "", executed: false });
    deliver();
    expect(labels()).toEqual([
      "started",
      "tool:file_read:started",
      "tool:file_read:finished",
      "tool:terminal:started",
      "tool:terminal:failed",
      "tool:web_search:started",
      "tool:web_search:failed",
    ]);
    expect(Object.keys(recordedEvents[2]?.event ?? {}).sort()).toEqual([
      "phase",
      "runId",
      "status",
      "threadId",
      "toolName",
    ]);
  });

  it("两种等待：approval 与 question，不给内容", async () => {
    await startRun();
    feed({ type: E.TOOL_PERMISSION_REQUEST, approval_id: "a1", tool_input: { cmd: "x" } });
    feed({ type: E.ASK_USER_QUESTION, question_id: "q1", question: "选哪个？" });
    deliver();
    expect(labels()).toEqual(["started", "waiting:approval", "waiting:question"]);
    expect(Object.keys(lastEvent() ?? {}).sort()).toEqual(["phase", "reason", "runId", "threadId"]);
  });
});
