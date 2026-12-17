/**
 * 预览里的 `ui.open_external` 完全照正式路径：`user_activated` 由 PluginSurfaceHost 收消息入口的
 * 核实器（createBridgeUserActivation）按浏览器激活状态改写，预览处理器只读改写后的值；
 * 前端不做额外的前置拒绝，网址确认与拒绝都由宿主负责。这里把入口核实器与预览处理器串起来测。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import type { BridgeEnvelope } from "../plugin-workspace/bridgeValidation";
import { createBridgeUserActivation } from "../plugin-workspace/surface/bridgeUserActivation";
import { PLUGIN_SURFACE_KIND } from "../plugin-workspace/surface/pluginSurfaceConstants";
import { createStudioPreviewBridgeHandler } from "./studioPreviewBridgeHandler";
import { STUDIO_PREVIEW_PLUGIN_ID } from "./studioPreviewConstants";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const INSTANCE = "preview-instance";
const URL_TO_OPEN = "https://example.com/docs";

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
  version: "0.2.0",
  package_path: "D:/work/preview/plugin.seplugin",
  epoch_root: "D:/work/preview/epoch-1",
  started_at: 0,
  dev_installed: false,
  dev_install_path: null,
  workspace_session: SESSION,
  granted_capabilities: ["ui.workspace", "ui.open_external"],
};

/** 浏览器激活状态由测试注入：消息事件带 userActivation（主路径）。 */
function messageEvent(browserActive: boolean): MessageEvent {
  return { userActivation: { isActive: browserActive } } as unknown as MessageEvent;
}

/** 走一遍「入口核实 → 预览处理器」，返回处理器的结果。 */
function openExternal(params: Record<string, unknown>, browserActive: boolean) {
  const activation = createBridgeUserActivation(
    { pluginId: `studio-preview:${INSTANCE}`, surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE },
    { messageEventSupported: () => true, hostPageActive: () => false },
  );
  const raw: BridgeEnvelope = {
    protocol_version: "1.0",
    instance_id: INSTANCE,
    nonce: SESSION.nonce,
    request_id: "request-open",
    method: PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL,
    params: { url: URL_TO_OPEN, ...params },
  };
  const handler = createStudioPreviewBridgeHandler({
    preview: PREVIEW,
    session: SESSION,
    localModeWorkers: [],
    language: () => "zh-CN",
    isDark: () => false,
    agentTrigger: () => null,
  });
  return handler({
    envelope: activation.verify(messageEvent(browserActive), raw),
    context: {
      pluginId: `studio-preview:${INSTANCE}`,
      workspaceId: SESSION.workspace_id,
      instanceId: INSTANCE,
      surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
    },
  });
}

function sentUserActivated(): unknown {
  const call = invokeCmd.mock.calls.find(
    ([command]) => command === CMD.PLUGIN_WORKSPACE_OPEN_EXTERNAL,
  );
  if (!call) throw new Error("open_external was not sent");
  return (call[1] as { request: { user_activated: unknown } }).request.user_activated;
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
});

describe("预览里的 ui.open_external", () => {
  it("插件没自称点击（浏览器也没确认）时传 false", async () => {
    await expect(openExternal({}, false)).resolves.toBeNull();
    expect(sentUserActivated()).toBe(false);
  });

  it("插件自报 true 但浏览器没确认，仍传 false", async () => {
    await openExternal({ user_activated: true }, false);
    expect(sentUserActivated()).toBe(false);
  });

  it("浏览器确认且插件自称时传 true，实例 id 用预览会话的", async () => {
    await openExternal({ user_activated: true }, true);

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_OPEN_EXTERNAL, {
      request: { instance_id: INSTANCE, url: URL_TO_OPEN, user_activated: true },
    });
  });

  it("宿主的拒绝原样回给插件", async () => {
    const rejection = {
      code: "PLUGIN_WORKSPACE_SESSION_EXPIRED",
      message: "studio preview session expired",
      retryable: false,
    };
    invokeCmd.mockRejectedValue(rejection);

    await expect(openExternal({ user_activated: true }, true)).rejects.toBe(rejection);
  });
});
