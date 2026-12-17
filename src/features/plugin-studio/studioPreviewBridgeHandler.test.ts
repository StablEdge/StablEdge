import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import { PLUGIN_SURFACE_KIND } from "../plugin-workspace/surface/pluginSurfaceConstants";
import type { PluginSurfaceRequest } from "../plugin-workspace/surface/pluginSurfaceTypes";
import {
  STUDIO_PREVIEW_SURFACE_KEY_PREFIX,
  STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
  createStudioPreviewBridgeHandler,
  studioPreviewMethodRouter,
  studioPreviewSurfaceKey,
} from "./studioPreviewBridgeHandler";
import { STUDIO_PREVIEW_PLUGIN_ID } from "./studioPreviewConstants";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

const SESSION: PluginWorkspaceSession = {
  plugin_id: STUDIO_PREVIEW_PLUGIN_ID,
  workspace_id: "main",
  instance_id: "preview-instance",
  nonce: "preview-nonce",
  placement: "replace_editor",
  title: "Preview",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  expires_at: 0,
};

function preview(overrides: Partial<StudioPreviewSession> = {}): StudioPreviewSession {
  return {
    epoch: "epoch-1",
    grant_id: "grant-1",
    plugin_id: "com.example.preview",
    version: "0.1.0",
    package_path: "D:/work/preview/plugin.seplugin",
    epoch_root: "D:/work/preview/epoch-1",
    started_at: 0,
    dev_installed: false,
    dev_install_path: null,
    workspace_session: SESSION,
    granted_capabilities: ["ui.workspace"],
    ...overrides,
  };
}

const DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;

let sequence = 0;
function request(method: string, params: Record<string, unknown> = {}): PluginSurfaceRequest {
  sequence += 1;
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: SESSION.instance_id,
      nonce: SESSION.nonce,
      request_id: `request-${sequence}`,
      method,
      params,
    },
    context: {
      pluginId: studioPreviewSurfaceKey(SESSION.instance_id),
      workspaceId: SESSION.workspace_id,
      instanceId: SESSION.instance_id,
      surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
    },
  };
}

function handler(session: StudioPreviewSession = preview(), isDark = false) {
  return createStudioPreviewBridgeHandler({
    preview: session,
    session: SESSION,
    localModeWorkers: [],
    language: () => "zh-CN",
    isDark: () => isDark,
    agentTrigger: () => null,
  });
}

async function ready(session: StudioPreviewSession, isDark = false) {
  const result = await handler(session, isDark)(request(PLUGIN_WORKSPACE_METHOD.BRIDGE_READY));
  return result as Record<string, unknown>;
}

beforeEach(() => {
  invokeCmd.mockReset();
});

describe("bridge.ready", () => {
  it("回宿主实际授予的能力、主题与空词条，不带账号身份；没声明多语言时不调宿主", async () => {
    const granted = ["ui.workspace", "storage.kv", "agent.trigger"];
    const result = await ready(preview({ granted_capabilities: granted }), true);

    expect(result).toMatchObject({
      plugin_id: SESSION.plugin_id,
      workspace_id: SESSION.workspace_id,
      instance_id: SESSION.instance_id,
      placement: SESSION.placement,
      granted_permissions: granted,
      theme: "dark",
      locale: "zh-CN",
      messages: {},
    });
    expect(result).not.toHaveProperty("user");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("宿主没写授权清单时只回 ui.workspace", async () => {
    const result = await ready(preview({ granted_capabilities: null }));
    expect(result.granted_permissions).toEqual(["ui.workspace"]);
  });

  it("声明了多语言时按保留 id 取预览包词表，读失败回空词表", async () => {
    const zh = {
      locale: "zh-CN",
      label: "中文",
      display_name: "预览",
      workspaces: {},
      starter_cards: {},
      chat_chips: {},
    };
    const i18n: StudioPreviewSession["i18n"] = { default_locale: "en-US", languages: [zh] };
    invokeCmd.mockResolvedValueOnce({ locale: "zh-CN", messages: { hello: "你好" } });

    const result = await ready(preview({ i18n }));

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_I18N_MESSAGES, {
      pluginId: STUDIO_PREVIEW_PLUGIN_ID,
      locale: "zh-CN",
    });
    expect(result).toMatchObject({ locale: "zh-CN", messages: { hello: "你好" } });

    invokeCmd.mockRejectedValueOnce(new Error("broken catalog"));
    await expect(ready(preview({ i18n }))).resolves.toMatchObject({ messages: {} });
  });
});

describe("本地应答", () => {
  it("ui.* 四个外观方法本地应答 null，不调宿主", async () => {
    const handle = handler();
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE,
      PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY,
      PLUGIN_WORKSPACE_METHOD.UI_REQUEST_PLACEMENT,
      PLUGIN_WORKSPACE_METHOD.UI_CLOSE,
    ]) {
      await expect(handle(request(method, { title: "x", dirty: true }))).resolves.toBeNull();
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("拒绝路径全程不调宿主", () => {
  it("没授予的能力回「capability is not granted」", async () => {
    const handle = handler();
    for (const [method, capability] of [
      [PLUGIN_WORKSPACE_METHOD.STORAGE_GET, "storage.kv"],
      [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_LIST, "storage.blob"],
      [PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH, "agent.context"],
      [PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT, "agent.events"],
      [PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL, "ui.open_external"],
      [PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER, "agent.trigger"],
    ]) {
      await expect(handle(request(method, { key: "k" })), method).rejects.toMatchObject({
        code: DENIED,
        message: `${capability} capability is not granted`,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("预览不支持的方法即使授予了相近能力也拒绝", async () => {
    const handle = handler(preview({ granted_capabilities: ["ui.workspace", "files.dialog"] }));
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.FILES_EXPORT_BLOB,
      PLUGIN_WORKSPACE_METHOD.FILES_OPEN_FILE,
      PLUGIN_WORKSPACE_METHOD.UI_CAPTURE_COMPLETE,
      "no.such.method",
    ]) {
      await expect(handle(request(method)), method).rejects.toMatchObject({
        code: DENIED,
        message: STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("agent.lite.* 在预览里一律拒绝，授予了 agent.lite 也一样（Q459：预览只接 agent.trigger）", async () => {
    const handle = handler(
      preview({ granted_capabilities: ["ui.workspace", "agent.lite", "agent.trigger"] }),
    );
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_STOP,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_THREADS_LIST,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_THREADS_GET,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_MODELS_LIST,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_PROJECTS_LIST,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_REVEAL,
    ]) {
      await expect(
        handle(request(method, { message: "hi", thread_id: "thread-1" })),
        method,
      ).rejects.toMatchObject({ code: DENIED, message: STUDIO_PREVIEW_UNAVAILABLE_MESSAGE });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("router 对 window.* / profile.* / surface.* 同样拒绝", async () => {
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN,
      PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
      PLUGIN_WORKSPACE_METHOD.SURFACE_POST_MESSAGE,
    ]) {
      await expect(studioPreviewMethodRouter(request(method)), method).rejects.toMatchObject({
        code: DENIED,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

it("预览登记键带专用前缀，不等于插件 id", () => {
  const key = studioPreviewSurfaceKey(SESSION.instance_id);
  expect(key.startsWith(STUDIO_PREVIEW_SURFACE_KEY_PREFIX)).toBe(true);
  expect(key).not.toBe(SESSION.plugin_id);
});
