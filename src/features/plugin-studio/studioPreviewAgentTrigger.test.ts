/**
 * 预览的 `agent.trigger`：和正式路径走同一个发送引擎（不限频、正忙排队、不限 4096 字），预览自己
 * 只管——每次预览一个对话（第一次触发时新建，同一次预览之后都发到它，重新预览另建）、来源记成
 * 预览专用 id、不带工作区绑定、不跳页、不支持抓图、预览停止后触发被拒。授权判定在转发层，见
 * studioPreviewForwarding.test.ts。引擎本身的行为见 plugin-agent-lite 的用例，这里换成假引擎。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import type { PluginAgentLiteSendRequest } from "../plugin-agent-lite";
import { createStudioPreviewAgentTrigger } from "./studioPreviewAgentTrigger";
import { STUDIO_PREVIEW_PLUGIN_ID } from "./studioPreviewConstants";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

interface FakeChat {
  threads: Array<{ id: string }>;
  switchThread: ReturnType<typeof vi.fn>;
}

const chat: FakeChat = { threads: [], switchThread: vi.fn() };
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat },
}));

const engine = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../plugin-agent-lite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugin-agent-lite")>()),
  sendPluginAgentLite: engine.send,
}));

const PLUGIN_ID = "com.example.preview";
const NAVIGATION_EVENT = "stabledge:plugin-agent-triggered";
/** 旧实现的正文上限与每分钟次数；现在都不再限制。 */
const LEGACY_MAX_MESSAGE_CHARS = 4096;
const LEGACY_TRIGGERS_PER_MINUTE = 3;

let created = 0;
let runs = 0;
/** 假引擎里「正在回复」的对话：发到这些对话的一轮按排队返回。 */
const busyThreads = new Set<string>();
/** 假引擎真正发出去的请求（`onThreadReady` 没抛错才算发出）。 */
const dispatched: PluginAgentLiteSendRequest[] = [];

/** 假引擎：照真引擎的约定落实对话（锚点还在就用它，否则新建）并同步回调 `onThreadReady`。 */
async function fakeSend(request: PluginAgentLiteSendRequest) {
  const anchor = request.anchorThreadId;
  const alive = typeof anchor === "string" && chat.threads.some((thread) => thread.id === anchor);
  let threadId = alive ? anchor : "";
  if (!alive) {
    created += 1;
    threadId = `thread-${created}`;
    chat.threads.push({ id: threadId });
  }
  request.onThreadReady?.(threadId, !alive);
  dispatched.push(request);
  runs += 1;
  return { runId: `run-${runs}`, threadId, queued: busyThreads.has(threadId) };
}

function trigger(epoch: string = crypto.randomUUID(), instanceId: string = crypto.randomUUID()) {
  const onTriggered = vi.fn();
  const controller = createStudioPreviewAgentTrigger({
    epoch,
    instanceId,
    pluginId: PLUGIN_ID,
    onTriggered,
  });
  return { controller, onTriggered, epoch, instanceId };
}

beforeEach(() => {
  // 用例跑在 node 环境，没有 window：给一个能收发事件的替身，才验得出「没有派发跳页事件」。
  vi.stubGlobal("window", new EventTarget());
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
  engine.send.mockReset();
  engine.send.mockImplementation(fakeSend);
  chat.threads = [];
  chat.switchThread = vi.fn();
  busyThreads.clear();
  dispatched.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("每次预览一个对话", () => {
  it("第一次触发新建对话并切过去；来源是预览专用 id，不带工作区绑定，审计用预览实例 id", async () => {
    const { controller, onTriggered, instanceId } = trigger();

    const result = await controller.trigger({ message: "  hello  " });

    const threadId = chat.threads[0].id;
    expect(result).toEqual({ trigger_id: "run-" + runs, thread_id: threadId, sent: true });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      origin: { pluginId: STUDIO_PREVIEW_PLUGIN_ID, instanceId, surfaceKind: "workspace" },
      message: `[插件预览 ${PLUGIN_ID} 主动触发]\nhello`,
      thread: { kind: "current" },
      anchorThreadId: null,
    });
    expect(dispatched[0].pluginBindings).toBeUndefined();
    expect(dispatched[0].resolveAttachments).toBeUndefined();
    expect(chat.switchThread).toHaveBeenCalledExactlyOnceWith(threadId);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT, {
      request: {
        instance_id: instanceId,
        trigger_id: result.trigger_id,
        thread_id: threadId,
        has_capture: false,
      },
    });
    expect(onTriggered).toHaveBeenCalledOnce();
  });

  it("同一次预览第二次触发不再建对话，发到同一个对话", async () => {
    const { controller } = trigger();

    const first = await controller.trigger({ message: "one" });
    const second = await controller.trigger({ message: "two" });

    expect(chat.threads).toHaveLength(1);
    expect(second.thread_id).toBe(first.thread_id);
    expect(dispatched[1].anchorThreadId).toBe(first.thread_id);
    expect(chat.switchThread).toHaveBeenCalledOnce();
  });

  it("重新预览（epoch 变了）后触发另建对话", async () => {
    const first = await trigger("epoch-a").controller.trigger({ message: "one" });
    const second = await trigger("epoch-b").controller.trigger({ message: "two" });

    expect(chat.threads).toHaveLength(2);
    expect(second.thread_id).not.toBe(first.thread_id);
  });

  it("用户删掉了本次预览的对话，再触发时重新建", async () => {
    const { controller } = trigger();
    const first = await controller.trigger({ message: "one" });
    chat.threads = [];

    const second = await controller.trigger({ message: "two" });

    expect(second.thread_id).not.toBe(first.thread_id);
    expect(chat.switchThread).toHaveBeenLastCalledWith(second.thread_id);
  });

  it("不派发跳到聊天页的事件", async () => {
    const navigate = vi.fn();
    window.addEventListener(NAVIGATION_EVENT, navigate);

    await trigger().controller.trigger({ message: "hello" });
    window.removeEventListener(NAVIGATION_EVENT, navigate);

    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("和正式路径一样不再限制的情形（Q459 接口契约 §3.6）", () => {
  it("连发不限频：超过旧的每分钟上限也都受理", async () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000_000);
    const { controller } = trigger();

    for (let index = 0; index < LEGACY_TRIGGERS_PER_MINUTE * 2; index += 1) {
      await expect(controller.trigger({ message: `m${index}` })).resolves.toMatchObject({
        sent: true,
      });
    }

    expect(dispatched).toHaveLength(LEGACY_TRIGGERS_PER_MINUTE * 2);
  });

  it("本次预览的对话正在回复时排队，照样返回已受理，不再回 BUSY", async () => {
    const { controller } = trigger();
    const first = await controller.trigger({ message: "one" });
    busyThreads.add(first.thread_id);

    const second = await controller.trigger({ message: "two" });

    expect(second).toMatchObject({ thread_id: first.thread_id, sent: true });
    expect(dispatched).toHaveLength(2);
  });

  it("正文超过旧的 4096 字上限照样发出", async () => {
    const { controller } = trigger();
    const long = "x".repeat(LEGACY_MAX_MESSAGE_CHARS + 1);

    await expect(controller.trigger({ message: long })).resolves.toMatchObject({ sent: true });

    expect(dispatched[0].message.endsWith(long)).toBe(true);
  });
});

describe("拒绝的情形", () => {
  it("预览停止后触发被拒，不建对话也不调宿主", async () => {
    const { controller } = trigger();
    controller.dispose();

    await expect(controller.trigger({ message: "hello" })).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(engine.send).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("准备期间（定模型、定对话）预览停止了，这一条不再发出，也不记审计", async () => {
    const { controller, onTriggered } = trigger();
    engine.send.mockImplementationOnce((request: PluginAgentLiteSendRequest) => {
      controller.dispose();
      return fakeSend(request);
    });

    await expect(controller.trigger({ message: "hello" })).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(dispatched).toHaveLength(0);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(onTriggered).not.toHaveBeenCalled();
  });

  it("带抓图附件、消息为空时拒绝，不建对话", async () => {
    const { controller } = trigger();

    await expect(
      controller.trigger({ message: "hi", capture_blob_id: "b", capture_provider_id: "p" }),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
    await expect(controller.trigger({ message: "   " })).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      details: { field: "message" },
    });
    expect(engine.send).not.toHaveBeenCalled();
    expect(chat.threads).toHaveLength(0);
  });
});
