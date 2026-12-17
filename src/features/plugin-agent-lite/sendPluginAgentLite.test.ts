/**
 * 插件发起 Agent Lite 引擎：定目标对话、模型校验、参数校验、真实受理 / 被拒与事件顺序。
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
  THREAD,
  expectError,
  fake,
  finishStream,
  nextMacrotask,
  phases,
  recordedEvents,
  request,
  resetFakeLiteHost,
  sentOptions,
} from "./pluginAgentLiteTestHarness";
import { installPluginAgentLiteEventSink } from "./runEvents";
import { resetPluginAgentLiteRuntime } from "./runQueue";
import { sendPluginAgentLite } from "./sendPluginAgentLite";

let uninstall: () => void = () => undefined;

beforeEach(() => {
  resetPluginAgentLiteRuntime();
  uninstall = resetFakeLiteHost();
  useOwnedThreadsStore.setState({ threads: {} });
});

afterEach(() => uninstall());

describe("定目标对话与模型", () => {
  it("new：只开标签不切走、登记为本插件建的对话，带插件来源按 Lite 发", async () => {
    const result = await sendPluginAgentLite(
      request({ thread: { kind: "new", projectId: "ws-1", title: " 周报 " } }),
    );
    expect(result).toEqual({ runId: "run-1", threadId: "thread-created", queued: false });
    expect(fake.state.chat.createThread).toHaveBeenCalledWith("ws-1", undefined, {
      activate: false,
      title: "周报",
    });
    expect(useOwnedThreadsStore.getState().threads["thread-created"]).toEqual({
      pluginId: "demo.notes",
      createdAt: 1_000,
    });
    expect(sentOptions()).toMatchObject({
      threadId: "thread-created",
      content: "帮我整理一下",
      chatMode: "agent",
      modelKey: "default-model",
      pluginOrigin: { ...ORIGIN, runId: "run-1" },
    });
  });

  it("new 的 project_id 不存在：PROJECT_NOT_FOUND，不建对话", async () => {
    await expectError(
      sendPluginAgentLite(request({ thread: { kind: "new", projectId: "ws-missing" } })),
      KIND.PROJECT_NOT_FOUND,
    );
    expect(fake.state.chat.createThread).not.toHaveBeenCalled();
  });

  it("id 不在列表里：重拉一次列表仍没有报 THREAD_NOT_FOUND", async () => {
    await expectError(
      sendPluginAgentLite(request({ thread: { kind: "id", threadId: "thread-gone" } })),
      KIND.THREAD_NOT_FOUND,
    );
    expect(fake.state.chat.refreshThreadList).toHaveBeenCalledTimes(1);
  });

  it("current：省略锚点用主窗口活动对话；锚在草稿上（null）按 new 落在草稿项目", async () => {
    const active = await sendPluginAgentLite(request({ thread: { kind: "current" } }));
    expect(active.threadId).toBe("thread-active");
    finishStream("thread-active");
    const drafted = await sendPluginAgentLite(request({ thread: undefined, anchorThreadId: null }));
    expect(drafted.threadId).toBe("thread-created");
    expect(fake.state.chat.createThread).toHaveBeenCalledWith("ws-draft", undefined, {
      activate: false,
    });
  });

  it("current 指向子代理执行线：按 new 处理", async () => {
    const result = await sendPluginAgentLite(
      request({ thread: undefined, anchorThreadId: "subagent:w1" }),
    );
    expect(result.threadId).toBe("thread-created");
  });

  it("插件指定无权用的模型：MODEL_NOT_ALLOWED，先于建对话", async () => {
    await expectError(
      sendPluginAgentLite(request({ thread: { kind: "new" }, modelKey: "secret-model" })),
      KIND.MODEL_NOT_ALLOWED,
    );
    expect(fake.state.chat.createThread).not.toHaveBeenCalled();
  });

  it("指定的模型只管这一轮，原样下发", async () => {
    await sendPluginAgentLite(request({ modelKey: "fast-model" }));
    expect(sentOptions()?.modelKey).toBe("fast-model");
  });

  it("模型目录等过一次仍未就绪：UNAVAILABLE", async () => {
    fake.state.catalogSettled = false;
    await expectError(sendPluginAgentLite(request()), KIND.UNAVAILABLE);
    expect(fake.host.awaitModelCatalog).toHaveBeenCalledTimes(1);
    expect(fake.state.chat.sendMessage).not.toHaveBeenCalled();
  });

  it("参数不合规：INVALID_REQUEST 并指出字段", async () => {
    const empty = await expectError(
      sendPluginAgentLite(request({ message: "  " })),
      KIND.INVALID_REQUEST,
    );
    expect(empty.details.field).toBe("message");
    const skills = Array.from({ length: 17 }, (_, index) => `skill-${index}`);
    const tooMany = await expectError(
      sendPluginAgentLite(request({ summon: { skills } })),
      KIND.INVALID_REQUEST,
    );
    expect(tooMany.details.field).toBe("summon.skills");
  });

  it("summon 透传为 explicitSkills / explicitCapabilities", async () => {
    await sendPluginAgentLite(
      request({
        summon: {
          skills: ["weekly-report"],
          capabilities: [{ kind: "mcp_server", target: "github" }],
        },
      }),
    );
    expect(sentOptions()).toMatchObject({
      explicitSkills: ["weekly-report"],
      explicitCapabilities: [{ kind: "mcp_server", target: "github" }],
    });
  });
});

describe("onThreadReady：目标对话落实后、发出之前同步回调", () => {
  it("新建对话回调 created=true，沿用已有对话回调 false；都在交给发送链路之前", async () => {
    const seen: Array<[string, boolean, number]> = [];
    const onThreadReady = (threadId: string, created: boolean) =>
      seen.push([threadId, created, fake.state.chat.sendMessage.mock.calls.length]);

    await sendPluginAgentLite(request({ thread: { kind: "new" }, onThreadReady }));
    await sendPluginAgentLite(request({ thread: { kind: "current" }, onThreadReady }));

    expect(seen).toEqual([
      ["thread-created", true, 0],
      ["thread-active", false, 1],
    ]);
  });

  it("回调抛错：这一轮不发出，错误原样抛给调用方", async () => {
    const stopped = new Error("surface closed");

    await expect(
      sendPluginAgentLite(
        request({
          onThreadReady: () => {
            throw stopped;
          },
        }),
      ),
    ).rejects.toBe(stopped);
    expect(fake.state.chat.sendMessage).not.toHaveBeenCalled();
    await nextMacrotask();
    expect(phases()).toEqual([]);
  });

  it("对话正忙排队的一轮只回调一次，空闲后重发时不再回调", async () => {
    const onThreadReady = vi.fn();
    fake.state.chat.sendMessage.mockImplementationOnce((options: SendMessageOptions) =>
      options.onRejected?.("thread_stream_active"),
    );

    await sendPluginAgentLite(request({ onThreadReady }));
    await vi.waitFor(() => expect(fake.host.waitForThreadIdle).toHaveBeenCalled());
    fake.wakeIdle();
    await vi.waitFor(() => expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(2));

    expect(onThreadReady).toHaveBeenCalledExactlyOnceWith(THREAD, false);
  });
});

describe("受理、被拒与事件顺序", () => {
  it("立即受理：先拿到返回值，再收到 started 事件（只发给发起实例）", async () => {
    const order: string[] = [];
    uninstall();
    uninstall = installPluginAgentLiteEventSink((instanceId, event) => {
      order.push(`event:${event.phase}`);
      recordedEvents.push({ instanceId, event });
    });
    const result = await sendPluginAgentLite(request());
    order.push("result");
    await vi.waitFor(() => expect(order).toEqual(["result", "event:started"]));
    expect(result.queued).toBe(false);
    expect(recordedEvents[0]?.instanceId).toBe("inst-1");
  });

  it("宿主报错被拒：reject REJECTED，带宿主错误码，不再有假成功", async () => {
    fake.state.chat.sendMessage.mockImplementationOnce((options: SendMessageOptions) =>
      options.onRejected?.(undefined, "AGENT_SOMETHING_FAILED"),
    );
    const error = await expectError(sendPluginAgentLite(request()), KIND.REJECTED);
    expect(error.details.hostErrorCode).toBe("AGENT_SOMETHING_FAILED");
    await nextMacrotask();
    expect(phases()).toEqual([]);
  });

  it("立即发出却被宿主以「对话忙」拒：转为排队，空闲后重发并受理", async () => {
    fake.state.chat.sendMessage.mockImplementationOnce((options: SendMessageOptions) =>
      options.onRejected?.("thread_stream_active"),
    );
    const result = await sendPluginAgentLite(request());
    expect(result.queued).toBe(true);
    await vi.waitFor(() => expect(fake.host.waitForThreadIdle).toHaveBeenCalled());
    fake.wakeIdle();
    await vi.waitFor(() => expect(phases()).toEqual(["run-1:queued", "run-1:started"]));
    expect(fake.state.chat.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("切了账号：UNAVAILABLE", async () => {
    fake.host.hostThreadBusy.mockImplementationOnce(async () => {
      fake.state.generation = 2;
      return false;
    });
    fake.state.chat.sendMessage.mockImplementationOnce(() => undefined);
    const pending = sendPluginAgentLite(request());
    await vi.waitFor(() => expect(fake.state.chat.sendMessage).toHaveBeenCalled());
    resetPluginAgentLiteRuntime();
    await expectError(pending, KIND.UNAVAILABLE);
  });
});
