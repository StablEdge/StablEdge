/**
 * `agent.trigger` 走发送引擎之后的行为（契约 §3.6、第 10 节第 1、19 条），以及发送时由界面决定的
 * 部分：截图附件（第 10 条）、锚点、工作区绑定、`onThreadReady`。引擎换成替身；权限、参数形状、
 * 错误映射见 dispatch.test.ts。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageAttachment } from "../../../entities/chat/historyTypes";
import type { PluginBindingPayload } from "../../../entities/chat/sendTypes";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../../platform/commands";
import { logger } from "../../../platform/log";
import {
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PluginAgentLiteError,
  type PluginAgentLiteSendRequest,
} from "../../plugin-agent-lite";
import { AGENT_CAPABILITY } from "./constants";
import {
  handleAgentBridgeMethod,
  runAgentTrigger,
  type AgentBridgeSurface,
  type AgentSendContext,
} from "./dispatch";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const engine = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../../plugin-agent-lite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-agent-lite")>()),
  sendPluginAgentLite: engine.send,
}));

const reveal = vi.hoisted(() => ({ run: vi.fn(), showChatPage: vi.fn() }));
vi.mock("./reveal", () => ({
  revealAgentLiteThread: reveal.run,
  showChatPage: reveal.showChatPage,
}));
vi.mock("./queries", () => ({}));
vi.mock("./threadMessages", () => ({}));

const ORIGIN = { pluginId: "demo.notes", instanceId: "inst-1", surfaceKind: "workspace" } as const;
const ALL = [AGENT_CAPABILITY.LITE, AGENT_CAPABILITY.TRIGGER, AGENT_CAPABILITY.CAPTURE];
const CAPTURE = { capture_blob_id: "blob-1", capture_provider_id: "shot" };
const ATTACHMENT = { id: "att-1" } as unknown as ImageAttachment;
/** 旧实现的正文上限与每分钟次数；现在都不再限制。 */
const LEGACY_MAX_MESSAGE_CHARS = 4096;
const LEGACY_TRIGGERS_PER_MINUTE = 3;

function surface(overrides: Partial<AgentBridgeSurface> = {}): AgentBridgeSurface {
  return { origin: ORIGIN, capabilities: ALL, ...overrides };
}

function sent(index = 0): PluginAgentLiteSendRequest {
  return engine.send.mock.calls[index][0] as PluginAgentLiteSendRequest;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  invokeCmd.mockResolvedValue(null);
  engine.send.mockResolvedValue({ runId: "run-1", threadId: "thread-1", queued: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agent.trigger 等价于往当前对话发一轮", () => {
  it("正文去掉首尾空白原样发出，不加前缀；返回旧形状，trigger_id 是这一轮的 run_id", async () => {
    const reply = await handleAgentBridgeMethod(
      METHOD.AGENT_TRIGGER,
      { message: "  帮我看看  " },
      surface(),
    );

    expect(reply).toEqual({
      handled: true,
      result: { trigger_id: "run-1", thread_id: "thread-1", sent: true },
    });
    expect(engine.send).toHaveBeenCalledExactlyOnceWith({
      origin: ORIGIN,
      message: "帮我看看",
      thread: { kind: "current" },
    });
    expect(reveal.showChatPage).toHaveBeenCalledOnce();
  });

  it("连发不限频：超过旧的每分钟上限也都交给引擎", async () => {
    for (let index = 0; index < LEGACY_TRIGGERS_PER_MINUTE * 2; index += 1) {
      await expect(runAgentTrigger({ message: `m${index}` }, surface())).resolves.toMatchObject({
        sent: true,
      });
    }

    expect(engine.send).toHaveBeenCalledTimes(LEGACY_TRIGGERS_PER_MINUTE * 2);
  });

  it("对话正忙时引擎排队，照样返回 sent: true", async () => {
    engine.send.mockResolvedValue({ runId: "run-2", threadId: "thread-1", queued: true });

    await expect(runAgentTrigger({ message: "hi" }, surface())).resolves.toEqual({
      trigger_id: "run-2",
      thread_id: "thread-1",
      sent: true,
    });
  });

  it("正文超过旧的 4096 字上限照样发出", async () => {
    const long = "x".repeat(LEGACY_MAX_MESSAGE_CHARS + 1);

    await runAgentTrigger({ message: long }, surface());

    expect(sent().message).toBe(long);
  });

  it.each(["", "   ", "\n\t"])("正文 %j 为空被拒，加了抬头也一样", async (message) => {
    for (const options of [{}, { header: "[预览]" }]) {
      await expect(runAgentTrigger({ message }, surface(), options)).rejects.toMatchObject({
        code: ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        details: { field: "message" },
      });
    }
    expect(engine.send).not.toHaveBeenCalled();
  });

  it("header 加在正文前另起一行；stayOnPage 时不切到对话页", async () => {
    await runAgentTrigger({ message: "hi" }, surface(), { header: "[预览]", stayOnPage: true });

    expect(sent().message).toBe("[预览]\nhi");
    expect(reveal.showChatPage).not.toHaveBeenCalled();
  });

  it("引擎拒绝时换成 bridge 错误，不记审计、不切页", async () => {
    engine.send.mockRejectedValue(
      new PluginAgentLiteError(KIND.REJECTED, { reason: "send_rejected" }),
    );

    await expect(runAgentTrigger({ message: "hi" }, surface())).rejects.toMatchObject({
      code: ERROR.PLUGIN_AGENT_LITE_REJECTED,
      details: { reason: "send_rejected" },
    });
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(reveal.showChatPage).not.toHaveBeenCalled();
  });
});

describe("审计改在受理之后记", () => {
  it("受理后带实例 id、run_id、对话 id 和有无截图记一条", async () => {
    await runAgentTrigger({ message: "hi" }, surface());

    expect(invokeCmd).toHaveBeenCalledExactlyOnceWith(CMD.PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT, {
      request: {
        instance_id: ORIGIN.instanceId,
        trigger_id: "run-1",
        thread_id: "thread-1",
        has_capture: false,
      },
    });
    expect(engine.send.mock.invocationCallOrder[0]).toBeLessThan(
      invokeCmd.mock.invocationCallOrder[0],
    );
  });

  it("审计抛错不影响结果，只写一条不含正文的日志", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    invokeCmd.mockRejectedValue(new Error("audit down"));

    await expect(runAgentTrigger({ message: "机密正文" }, surface())).resolves.toMatchObject({
      sent: true,
    });
    await settle();

    expect(warn).toHaveBeenCalledOnce();
    const logged = warn.mock.calls[0].map((part) => String(part)).join(" ");
    expect(logged).toContain("run-1");
    expect(logged).not.toContain("机密正文");
  });

  it("agent.lite.send 不记这条审计", async () => {
    await handleAgentBridgeMethod(METHOD.AGENT_LITE_SEND, { message: "hi" }, surface());

    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("截图附件", () => {
  it.each([METHOD.AGENT_TRIGGER, METHOD.AGENT_LITE_SEND])(
    "%s：界面不支持截图时带截图被拒，哪怕有 agent.capture 权限",
    async (method) => {
      await expect(
        handleAgentBridgeMethod(method, { message: "hi", ...CAPTURE }, surface()),
      ).rejects.toMatchObject({ code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
      expect(engine.send).not.toHaveBeenCalled();
    },
  );

  it.each([METHOD.AGENT_TRIGGER, METHOD.AGENT_LITE_SEND])(
    "%s：界面支持截图但没有 agent.capture 权限时被拒",
    async (method) => {
      const saveCapture = vi.fn();
      const target = surface({
        capabilities: [AGENT_CAPABILITY.LITE, AGENT_CAPABILITY.TRIGGER],
        saveCapture,
      });

      await expect(
        handleAgentBridgeMethod(method, { message: "hi", ...CAPTURE }, target),
      ).rejects.toMatchObject({ code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
      expect(engine.send).not.toHaveBeenCalled();
      expect(saveCapture).not.toHaveBeenCalled();
    },
  );

  it("有权限时等目标对话定下来再转存，转存结果作为这一轮的附件，审计记有截图", async () => {
    const saveCapture = vi.fn().mockResolvedValue(ATTACHMENT);

    await runAgentTrigger({ message: "hi", ...CAPTURE }, surface({ saveCapture }));

    expect(saveCapture).not.toHaveBeenCalled();
    await expect(sent().resolveAttachments?.("thread-9")).resolves.toEqual([ATTACHMENT]);
    expect(saveCapture).toHaveBeenCalledExactlyOnceWith(
      { blobId: "blob-1", providerId: "shot" },
      "thread-9",
    );
    expect(invokeCmd.mock.calls[0][1]).toMatchObject({ request: { has_capture: true } });
  });

  it.each([
    { capture_blob_id: "blob-1" },
    { capture_provider_id: "shot" },
    { capture_blob_id: "", capture_provider_id: "shot" },
    { capture_blob_id: null, capture_provider_id: null },
  ])("两个截图字段没给全（%j）当作没带截图", async (partial) => {
    await runAgentTrigger({ message: "hi", ...partial }, surface());

    expect(sent().resolveAttachments).toBeUndefined();
  });
});

describe("发送时由界面决定的部分", () => {
  const BINDING = { kind: "surface", instance_id: "inst-1" } as unknown as PluginBindingPayload;

  function withContext(context: AgentSendContext) {
    return surface({ sendContext: () => context });
  }

  it("锚点原样带给引擎：对话 id、null（锚在草稿上）；没给就不带", async () => {
    await runAgentTrigger({ message: "a" }, withContext({ anchorThreadId: "thread-7" }));
    await runAgentTrigger({ message: "b" }, withContext({ anchorThreadId: null }));
    await runAgentTrigger({ message: "c" }, withContext({}));

    expect(sent(0).anchorThreadId).toBe("thread-7");
    expect(sent(1).anchorThreadId).toBeNull();
    expect(sent(2)).not.toHaveProperty("anchorThreadId");
  });

  it("有工作区绑定才带，空列表不带", async () => {
    await runAgentTrigger({ message: "a" }, withContext({ pluginBindings: [BINDING] }));
    await runAgentTrigger({ message: "b" }, withContext({ pluginBindings: [] }));

    expect(sent(0).pluginBindings).toEqual([BINDING]);
    expect(sent(1)).not.toHaveProperty("pluginBindings");
  });

  it("每次发送现取一份上下文", async () => {
    const sendContext = vi.fn(() => ({}));

    await runAgentTrigger({ message: "a" }, surface({ sendContext }));
    await runAgentTrigger({ message: "b" }, surface({ sendContext }));

    expect(sendContext).toHaveBeenCalledTimes(2);
  });

  it.each([
    [METHOD.AGENT_TRIGGER, {}, true],
    [METHOD.AGENT_LITE_SEND, {}, true],
    [METHOD.AGENT_LITE_SEND, { thread: { kind: "current" } }, true],
    [METHOD.AGENT_LITE_SEND, { thread: { kind: "new" } }, false],
    [METHOD.AGENT_LITE_SEND, { thread: { kind: "id", thread_id: "thread-3" } }, false],
  ])("%s %j：onThreadReady 的 current 是 %s", async (method, extra, current) => {
    const onThreadReady = vi.fn();

    await handleAgentBridgeMethod(
      method,
      { message: "hi", ...extra },
      withContext({ onThreadReady }),
    );
    sent().onThreadReady?.("thread-new", true);

    expect(onThreadReady).toHaveBeenCalledExactlyOnceWith("thread-new", true, current);
  });
});
