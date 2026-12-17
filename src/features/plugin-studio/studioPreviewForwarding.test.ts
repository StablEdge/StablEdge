/**
 * 预览按授权转发：授权了照正式路径调宿主（实例 id 用预览的），没授权或不支持就拒绝、不调宿主。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import type { BridgeEnvelope } from "../plugin-workspace/bridgeValidation";
import type { StudioPreviewAgentTrigger } from "./studioPreviewAgentTrigger";
import {
  STUDIO_PREVIEW_PLUGIN_ID,
  STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
} from "./studioPreviewConstants";
import {
  forwardStudioPreviewMethod,
  type StudioPreviewForwardContext,
} from "./studioPreviewForwarding";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => ({ token: "scope-token", generation: 1 }),
}));

const INSTANCE = "preview-instance";
const DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;

const SESSION: PluginWorkspaceSession = {
  plugin_id: STUDIO_PREVIEW_PLUGIN_ID,
  workspace_id: "main",
  instance_id: INSTANCE,
  nonce: "nonce",
  placement: "replace_editor",
  title: "Preview",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  expires_at: 0,
};

function preview(granted: string[]): StudioPreviewSession {
  return {
    epoch: "epoch-1",
    grant_id: "grant-1",
    plugin_id: "com.example.preview",
    version: "0.2.0",
    package_path: "D:/work/preview/plugin.seplugin",
    epoch_root: "D:/work/preview/epoch-1",
    started_at: 0,
    dev_installed: false,
    dev_install_path: null,
    workspace_session: SESSION,
    granted_capabilities: granted,
  };
}

function context(
  granted: string[],
  agentTrigger: () => StudioPreviewAgentTrigger | null = () => null,
): StudioPreviewForwardContext {
  return {
    preview: preview(granted),
    session: SESSION,
    granted,
    localModeWorkers: [],
    pendingWorkerRequests: new Set(),
    snapshot: { version: null },
    agentTrigger,
  };
}

function envelope(method: string, params: Record<string, unknown> = {}): BridgeEnvelope {
  return {
    protocol_version: "1.0",
    instance_id: INSTANCE,
    nonce: "nonce",
    request_id: `request-${method}`,
    method,
    params,
  };
}

beforeEach(() => {
  invokeCmd.mockReset();
});

describe("存储", () => {
  it("授权了 storage.kv：照正式路径调宿主，实例 id 用预览会话的", async () => {
    invokeCmd.mockResolvedValue('{"count":2}');
    const ctx = context(["ui.workspace", "storage.kv"]);

    const result = await forwardStudioPreviewMethod(
      envelope(PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "counter" }),
      ctx,
    );

    expect(result).toEqual({ handled: true, result: { count: 2 } });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_KV_GET, {
      request: { instance_id: INSTANCE, key: "counter" },
    });
  });

  it("没授权 storage.blob 时拒绝且不调宿主", async () => {
    const ctx = context(["ui.workspace", "storage.kv"]);

    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_BEGIN, {
          media_type: "image/png",
          total_bytes: 4,
        }),
        ctx,
      ),
    ).rejects.toMatchObject({ code: DENIED, message: "storage.blob capability is not granted" });
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("授权了 storage.blob：开始上传照正式路径传参", async () => {
    invokeCmd.mockResolvedValue("upload-1");
    const ctx = context(["ui.workspace", "storage.blob"]);

    await forwardStudioPreviewMethod(
      envelope(PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_BEGIN, {
        media_type: "image/png",
        total_bytes: 4,
        filename: "a.png",
      }),
      ctx,
    );

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_BLOB_BEGIN, {
      request: {
        instance_id: INSTANCE,
        media_type: "image/png",
        total_bytes: 4,
        filename: "a.png",
      },
    });
  });
});

describe("宿主服务", () => {
  it("授权了 system.metrics.read：用保留 id 与预览实例 id 调宿主", async () => {
    invokeCmd.mockResolvedValue('{"cpu":1}');
    const ctx = context(["ui.workspace", "system.metrics.read"]);

    const result = await forwardStudioPreviewMethod(
      envelope(PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE, {
        service_id: "host.system_metrics",
        method: "sample",
      }),
      ctx,
    );

    expect(result).toEqual({ handled: true, result: { cpu: 1 } });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_HOST_SERVICE_INVOKE, {
      request: expect.objectContaining({
        plugin_id: STUDIO_PREVIEW_PLUGIN_ID,
        instance_id: INSTANCE,
        service_id: "host.system_metrics",
      }),
    });
  });

  it("没授权 net.fetch 拒绝；名单外的服务按不支持拒绝；都不调宿主", async () => {
    const ctx = context(["ui.workspace", "system.metrics.read"]);

    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE, {
          service_id: "host.net_fetch",
          method: "fetch",
        }),
        ctx,
      ),
    ).rejects.toMatchObject({ code: DENIED, message: "net.fetch capability is not granted" });
    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE, {
          service_id: "host.clipboard",
          method: "read",
        }),
        ctx,
      ),
    ).rejects.toMatchObject({ code: DENIED, message: STUDIO_PREVIEW_UNAVAILABLE_MESSAGE });
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("上下文与事件", () => {
  it("context.publish 调宿主并记下版本；events.emit 只校验不转发", async () => {
    invokeCmd.mockResolvedValue({ instance_id: INSTANCE, version: 7, context_json: "{}" });
    const ctx = context(["ui.workspace", "agent.context", "agent.events"]);
    const domEvent = vi.fn();
    // 用例跑在 node 环境，没有 window：给一个能收发事件的替身。
    vi.stubGlobal("window", new EventTarget());
    window.addEventListener("stabledge:plugin-workspace-event", domEvent);

    const published = await forwardStudioPreviewMethod(
      envelope(PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH, { snapshot: { page: 1 } }),
      ctx,
    );
    const emitted = await forwardStudioPreviewMethod(
      envelope(PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT, { name: "ping", payload: 1 }),
      ctx,
    );
    window.removeEventListener("stabledge:plugin-workspace-event", domEvent);
    vi.unstubAllGlobals();

    expect(published).toEqual({ handled: true, result: { version: 7 } });
    expect(ctx.snapshot.version).toBe(7);
    expect(emitted).toEqual({ handled: true, result: null });
    expect(invokeCmd).toHaveBeenCalledOnce();
    expect(domEvent).not.toHaveBeenCalled();
  });

  it("没授权 agent.context 时拒绝且不调宿主", async () => {
    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH, { snapshot: {} }),
        context(["ui.workspace"]),
      ),
    ).rejects.toMatchObject({ code: DENIED, message: "agent.context capability is not granted" });
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("agent.trigger 的授权", () => {
  it("没授权时拒绝，连触发器都不取", async () => {
    const agentTrigger = vi.fn(() => null);

    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER, { message: "hi" }),
        context(["ui.workspace"], agentTrigger),
      ),
    ).rejects.toMatchObject({ code: DENIED, message: "agent.trigger capability is not granted" });
    expect(agentTrigger).not.toHaveBeenCalled();
  });

  it("授权了就交给本次预览的触发器；界面已卸载时回 NOT_ACTIVE", async () => {
    const sent = { trigger_id: "t", thread_id: "thread-1", sent: true as const };
    const trigger = vi.fn(() => Promise.resolve(sent));
    const live = context(["ui.workspace", "agent.trigger"], () => ({ trigger, dispose: vi.fn() }));
    const params = { message: "hi" };

    await expect(
      forwardStudioPreviewMethod(envelope(PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER, params), live),
    ).resolves.toEqual({ handled: true, result: sent });
    expect(trigger).toHaveBeenCalledWith(params);
    await expect(
      forwardStudioPreviewMethod(
        envelope(PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER, params),
        context(["ui.workspace", "agent.trigger"]),
      ),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE });
  });
});

describe("预览不支持的方法", () => {
  it("files.* 与 ui.capture_complete 不在支持名单里，交回调用方拒绝", async () => {
    const ctx = context(["ui.workspace", "files.dialog", "agent.capture"]);
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.FILES_EXPORT_BLOB,
      PLUGIN_WORKSPACE_METHOD.FILES_OPEN_FILE,
      PLUGIN_WORKSPACE_METHOD.UI_CAPTURE_COMPLETE,
    ]) {
      await expect(forwardStudioPreviewMethod(envelope(method), ctx), method).resolves.toEqual({
        handled: false,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
