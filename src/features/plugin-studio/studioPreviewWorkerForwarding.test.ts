/**
 * 预览界面的 Worker 调用：前端按请求的 worker_id 临时拼一条 Worker，本电脑模式名单里的缺省
 * 请求 unrestricted、其余请求 sandbox；勾没勾、Worker 是否声明都由宿主按预览登记判定，
 * 宿主的拒绝原样回给插件。服务依赖与 `runtime.*` 预览不支持，前端直接拒绝、不调宿主。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import type { BridgeEnvelope } from "../plugin-workspace/bridgeValidation";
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

const INSTANCE = "preview-instance";
const VERSION = "0.2.0";
const LOCAL_WORKER = "local-a";
const PLAIN_WORKER = "plain";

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

const PREVIEW: StudioPreviewSession = {
  epoch: "epoch-1",
  grant_id: "grant-1",
  plugin_id: "com.example.preview",
  version: VERSION,
  package_path: "D:/work/preview/plugin.seplugin",
  epoch_root: "D:/work/preview/epoch-1",
  started_at: 0,
  dev_installed: false,
  dev_install_path: null,
  workspace_session: SESSION,
  granted_capabilities: ["ui.workspace"],
};

function context(): StudioPreviewForwardContext {
  return {
    preview: PREVIEW,
    session: SESSION,
    granted: ["ui.workspace"],
    localModeWorkers: [LOCAL_WORKER],
    pendingWorkerRequests: new Set(),
    snapshot: { version: null },
    agentTrigger: () => null,
  };
}

function invoke(params: Record<string, unknown>): BridgeEnvelope {
  return {
    protocol_version: "1.0",
    instance_id: INSTANCE,
    nonce: "nonce",
    request_id: "request-worker",
    method: PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE,
    params: { operation: "run", input: { n: 1 }, client_request_id: "client-1", ...params },
  };
}

interface SentRequest {
  caller: Record<string, unknown>;
  policy: string;
  service_id: string | null;
}

function sentRequest(): SentRequest {
  const call = invokeCmd.mock.calls.find(([command]) => command === CMD.PLUGIN_WORKER_INVOKE);
  if (!call) throw new Error("worker invoke was not sent");
  return (call[1] as { request: SentRequest }).request;
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue({
    request_id: "client-1",
    result_json: '{"ok":true}',
    duration_ms: 3,
    service_id: null,
  });
});

describe("预览 Worker 调用", () => {
  it("本电脑模式名单里的 Worker 缺省请求 unrestricted", async () => {
    const result = await forwardStudioPreviewMethod(invoke({ worker_id: LOCAL_WORKER }), context());

    expect(sentRequest().policy).toBe("unrestricted");
    expect(result).toEqual({
      handled: true,
      result: { request_id: "client-1", output: { ok: true }, duration_ms: 3, service_id: null },
    });
  });

  it("普通 Worker 缺省请求 sandbox；显式传的 policy 原样带上", async () => {
    await forwardStudioPreviewMethod(invoke({ worker_id: PLAIN_WORKER }), context());
    expect(sentRequest().policy).toBe("sandbox");

    invokeCmd.mockClear();
    await forwardStudioPreviewMethod(
      invoke({ worker_id: LOCAL_WORKER, policy: "sandbox" }),
      context(),
    );
    expect(sentRequest().policy).toBe("sandbox");
  });

  it("调用方带齐保留 id、预览包版本与预览实例 id，不带技能名", async () => {
    const ctx = context();
    ctx.snapshot.version = 4;

    await forwardStudioPreviewMethod(invoke({ worker_id: PLAIN_WORKER }), ctx);

    expect(sentRequest().caller).toMatchObject({
      plugin_id: STUDIO_PREVIEW_PLUGIN_ID,
      plugin_version: VERSION,
      worker_id: PLAIN_WORKER,
      worker_instance_id: INSTANCE,
      workspace_id: SESSION.workspace_id,
      workspace_instance_id: INSTANCE,
      snapshot_version: 4,
      skill_name: null,
    });
    expect(sentRequest().service_id).toBeNull();
  });

  it("未声明的 Worker 也转给宿主，宿主的拒绝原样回给插件", async () => {
    const rejection = {
      code: "PLUGIN_WORKER_BINDING_INVALID",
      message: "worker is not declared by the preview package",
      retryable: false,
      details: { worker_id: "ghost" },
    };
    invokeCmd.mockRejectedValue(rejection);

    await expect(
      forwardStudioPreviewMethod(invoke({ worker_id: "ghost" }), context()),
    ).rejects.toBe(rejection);
    expect(sentRequest().caller).toMatchObject({ worker_id: "ghost" });
  });

  it("带 service_id 或 runtime.* 的调用预览不支持，不调宿主", async () => {
    for (const params of [
      { worker_id: PLAIN_WORKER, service_id: "svc" },
      { worker_id: PLAIN_WORKER, operation: "runtime.chat" },
    ]) {
      await expect(forwardStudioPreviewMethod(invoke(params), context())).rejects.toMatchObject({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        message: STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("worker.status 照正式路径查宿主", async () => {
    invokeCmd.mockResolvedValue(null);

    const result = await forwardStudioPreviewMethod(
      { ...invoke({}), method: PLUGIN_WORKSPACE_METHOD.WORKER_STATUS, params: { request_id: "r" } },
      context(),
    );

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKER_STATUS, { requestId: "r" });
    expect(result).toMatchObject({ handled: true, result: { request_id: "r" } });
  });
});
