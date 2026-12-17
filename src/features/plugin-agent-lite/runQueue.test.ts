/**
 * 插件发起 Agent Lite 引擎：同一对话先进先出排队、不同对话并行、按插件停止。
 * store 与宿主能力全部经 `liteHost`，这里整体换成 harness 里的假实现。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SendMessageOptions } from "../../entities/chat/types";

vi.mock("./liteHost", async () => ({
  liteHost: (await import("./pluginAgentLiteTestHarness")).fake.host,
}));

import { PLUGIN_AGENT_LITE_ERROR_KIND as KIND } from "./constants";
import { useOwnedThreadsStore } from "./ownedThreadsStore";
import {
  ORIGIN,
  OTHER_ORIGIN,
  THREAD,
  USER_STREAM,
  fake,
  finishStream,
  nextMacrotask,
  phases,
  recordedEvents,
  request,
  resetFakeLiteHost,
  sentOptions,
} from "./pluginAgentLiteTestHarness";
import { resetPluginAgentLiteRuntime } from "./runQueue";
import { sendPluginAgentLite } from "./sendPluginAgentLite";
import { stopPluginAgentLiteRun, stopPluginAgentLiteRunById } from "./stopRun";

let uninstall: () => void = () => undefined;

beforeEach(() => {
  resetPluginAgentLiteRuntime();
  uninstall = resetFakeLiteHost();
  useOwnedThreadsStore.setState({ threads: {} });
});

afterEach(() => uninstall());

describe("同一对话先进先出排队", () => {
  it("对话正在跑：立即返回 queued 并发 queued 事件，前一轮结束后按顺序发出", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    const first = await sendPluginAgentLite(request());
    const second = await sendPluginAgentLite(request({ message: "第二条" }));
    expect([first.queued, second.queued]).toEqual([true, true]);
    expect(fake.state.chat.sendMessage).not.toHaveBeenCalled();

    finishStream(THREAD);
    await vi.waitFor(() => expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(1));
    expect(sentOptions(0)?.content).toBe("帮我整理一下");

    finishStream(THREAD);
    await vi.waitFor(() => expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(2));
    expect(sentOptions(1)?.content).toBe("第二条");
    // run-1 的流没带终止帧就消失（如被撤回）：按 stopped 收尾，且先于 run-2 开始。
    await vi.waitFor(() =>
      expect(phases()).toEqual([
        "run-1:queued",
        "run-2:queued",
        "run-1:started",
        "run-1:stopped",
        "run-2:started",
      ]),
    );
  });

  it("排队中的一轮发出时被拒：发 rejected 事件", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    await sendPluginAgentLite(request());
    fake.state.chat.sendMessage.mockImplementationOnce((options: SendMessageOptions) =>
      options.onRejected?.(undefined, "AGENT_MODEL_GATE"),
    );
    finishStream(THREAD);
    await vi.waitFor(() => expect(phases()).toEqual(["run-1:queued", "run-1:rejected"]));
    expect(recordedEvents[1]?.event).toMatchObject({
      kind: KIND.REJECTED,
      details: { hostErrorCode: "AGENT_MODEL_GATE" },
    });
  });

  it("不同对话互不等待", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    const blocked = await sendPluginAgentLite(request());
    const free = await sendPluginAgentLite(
      request({ thread: { kind: "id", threadId: "thread-active" } }),
    );
    expect(blocked.queued).toBe(true);
    expect(free.queued).toBe(false);
  });
});

describe("停止", () => {
  it("停本插件正在跑的一轮：停流并发 stopped", async () => {
    await sendPluginAgentLite(request());
    expect(stopPluginAgentLiteRun(ORIGIN, THREAD)).toEqual({ stopped: true });
    expect(fake.state.chat.stopStreaming).toHaveBeenCalledWith(THREAD);
    await vi.waitFor(() => expect(phases()).toEqual(["run-1:started", "run-1:stopped"]));
  });

  it("用户自己发起的、别的插件发起的都不能停", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    expect(stopPluginAgentLiteRun(ORIGIN, THREAD)).toEqual({ stopped: false });
    finishStream(THREAD);
    await sendPluginAgentLite(request());
    expect(stopPluginAgentLiteRun(OTHER_ORIGIN, THREAD)).toEqual({ stopped: false });
    expect(fake.state.chat.stopStreaming).not.toHaveBeenCalled();
  });

  it("停排队中的一轮：从队列里拿掉，之后不会发出", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    await sendPluginAgentLite(request());
    expect(stopPluginAgentLiteRun(ORIGIN, THREAD)).toEqual({ stopped: true });
    finishStream(THREAD);
    await nextMacrotask();
    expect(fake.state.chat.sendMessage).not.toHaveBeenCalled();
    expect(fake.state.chat.stopStreaming).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(phases()).toEqual(["run-1:queued", "run-1:stopped"]));
  });
});

describe("按 run id 停（宿主内部用）", () => {
  it("只停指定的那一轮：本插件在同一对话上正在跑的那一轮不受影响", async () => {
    const running = await sendPluginAgentLite(request());
    const queued = await sendPluginAgentLite(request({ message: "第二条" }));
    expect([running.queued, queued.queued]).toEqual([false, true]);

    expect(stopPluginAgentLiteRunById(ORIGIN, queued.runId)).toEqual({ stopped: true });
    expect(fake.state.chat.stopStreaming).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(phases()).toContain(`${queued.runId}:stopped`));
    expect(phases()).not.toContain(`${running.runId}:stopped`);
    // 前一轮结束后，被撤掉的那一轮不会再发出。
    finishStream(THREAD);
    await nextMacrotask();
    expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("排在更早一轮后面的也能单独拿掉，更早的照常发出", async () => {
    fake.state.chat.streamingByThread[THREAD] = { ...USER_STREAM };
    const first = await sendPluginAgentLite(request());
    const second = await sendPluginAgentLite(request({ message: "第二条" }));

    expect(stopPluginAgentLiteRunById(ORIGIN, second.runId)).toEqual({ stopped: true });
    finishStream(THREAD);
    await vi.waitFor(() => expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(1));
    expect(sentOptions(0)?.content).toBe("帮我整理一下");
    await vi.waitFor(() => expect(phases()).toContain(`${first.runId}:started`));
    expect(phases()).toContain(`${second.runId}:stopped`);
    expect(phases()).not.toContain(`${first.runId}:stopped`);
  });

  it("正在跑的就是这一轮：停流并发 stopped", async () => {
    const run = await sendPluginAgentLite(request());
    expect(stopPluginAgentLiteRunById(ORIGIN, run.runId)).toEqual({ stopped: true });
    expect(fake.state.chat.stopStreaming).toHaveBeenCalledWith(THREAD);
    await vi.waitFor(() => expect(phases()).toEqual(["run-1:started", "run-1:stopped"]));
  });

  it("别的插件的、不存在的、已经停过的都返回 stopped:false", async () => {
    const run = await sendPluginAgentLite(request());
    expect(stopPluginAgentLiteRunById(OTHER_ORIGIN, run.runId)).toEqual({ stopped: false });
    expect(stopPluginAgentLiteRunById(ORIGIN, "run-missing")).toEqual({ stopped: false });
    expect(fake.state.chat.stopStreaming).not.toHaveBeenCalled();
    expect(stopPluginAgentLiteRunById(ORIGIN, run.runId)).toEqual({ stopped: true });
    expect(stopPluginAgentLiteRunById(ORIGIN, run.runId)).toEqual({ stopped: false });
    expect(fake.state.chat.stopStreaming).toHaveBeenCalledTimes(1);
  });
});
