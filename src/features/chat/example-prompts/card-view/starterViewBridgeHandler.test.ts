/**
 * 查看浮层 bridge 处理器：白名单、默认拒绝；`starter_view.apply` 要用户激活，且只把 instanceId
 * 交给执行方，页面发来的其余字段不往下传。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginStarterViewSession } from "../../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../../generated/pluginWorkspaceProtocol";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { PLUGIN_SURFACE_KIND } from "../../../plugin-workspace/surface/pluginSurfaceConstants";
import { dispatchPluginSurfaceRequest } from "../../../plugin-workspace/surface/pluginSurfaceDispatch";
import type { PluginSurfaceRequest } from "../../../plugin-workspace/surface/pluginSurfaceTypes";
import {
  createStarterViewBridgeHandler,
  starterViewMethodRouter,
  type StarterViewBridgeDeps,
} from "./starterViewBridgeHandler";
import { STARTER_VIEW_ALLOWED_METHODS } from "./starterViewConstants";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  getValue: vi.fn(),
  worker: vi.fn(),
  messages: vi.fn(),
}));
vi.mock("../../../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../../../platform/pluginWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/pluginWorkspace")>()),
  getPluginWorkspaceValue: mocks.getValue,
}));
vi.mock("../../../plugin-workspace/pluginWorkerBridge", () => ({
  handleWorkerBridgeMethod: mocks.worker,
}));
vi.mock("../../../plugin-workspace/pluginWorkspaceLabels", () => ({
  loadPluginMessages: mocks.messages,
}));

const DENIED = ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const PLUGIN = "com.example.demo";
const INSTANCE = "view-inst";
const VIEW_CONTEXT = { card_id: "outline", source: "static", ref: "tpl-1", locale: "zh-CN" };

const SESSION = {
  pluginId: PLUGIN,
  workspaceId: "preview",
  instanceId: INSTANCE,
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  nonce: "nonce",
  bridgeVersion: "1.0",
  title: "Preview",
  initialContext: VIEW_CONTEXT,
} as unknown as PluginStarterViewSession;

const DEFINITION = {
  pluginId: PLUGIN,
  i18n: null,
  capabilities: ["ui.workspace", "storage.kv"],
  workers: [],
  workspace: { id: "preview" },
} as unknown as AvailablePluginWorkspace;

let sequence = 0;
function request(method: string, params: Record<string, unknown> = {}): PluginSurfaceRequest {
  sequence += 1;
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: INSTANCE,
      nonce: "nonce",
      request_id: `request-${sequence}`,
      method,
      params,
    },
    context: {
      pluginId: PLUGIN,
      workspaceId: "preview",
      instanceId: INSTANCE,
      surfaceKind: PLUGIN_SURFACE_KIND.STARTER_VIEW,
      initialContext: { starter_view: VIEW_CONTEXT },
    },
  };
}

function setup(overrides: Partial<StarterViewBridgeDeps> = {}) {
  const deps: StarterViewBridgeDeps = {
    session: SESSION,
    definition: () => Promise.resolve(DEFINITION),
    language: () => "zh-CN",
    isDark: () => true,
    onReady: vi.fn(),
    onClose: vi.fn(),
    apply: vi.fn().mockResolvedValue({ action: "fill" }),
    ...overrides,
  };
  return { deps, handle: createStarterViewBridgeHandler(deps) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.messages.mockResolvedValue({ locale: "zh-CN", messages: { hello: "你好" } });
});

describe("放行的方法", () => {
  it("bridge.ready 回身份、能力、主题与词表，并通知浮层就绪", async () => {
    const { deps, handle } = setup();
    await expect(handle(request(METHOD.BRIDGE_READY))).resolves.toMatchObject({
      plugin_id: PLUGIN,
      workspace_id: "preview",
      instance_id: INSTANCE,
      granted_permissions: DEFINITION.capabilities,
      theme: "dark",
      locale: "zh-CN",
      messages: { hello: "你好" },
    });
    expect(deps.onReady).toHaveBeenCalledTimes(1);
  });

  it("经派发层时 bridge.ready 带上 initial_context.starter_view", async () => {
    const { handle } = setup();
    const result = await dispatchPluginSurfaceRequest(request(METHOD.BRIDGE_READY), {
      handler: handle,
      router: starterViewMethodRouter,
    });
    expect(result).toMatchObject({ initial_context: { starter_view: VIEW_CONTEXT } });
  });

  it("storage.get 读本会话的存储；ui.close 应答 null 并关浮层", async () => {
    mocks.getValue.mockResolvedValue("v");
    const { deps, handle } = setup();
    await expect(handle(request(METHOD.STORAGE_GET, { key: "k" }))).resolves.toBe("v");
    expect(mocks.getValue).toHaveBeenCalledWith(INSTANCE, "k");

    await expect(handle(request(METHOD.UI_CLOSE))).resolves.toBeNull();
    expect(deps.onClose).toHaveBeenCalledTimes(1);
  });

  it("worker.invoke 交本插件 Worker；拿不到定义时拒绝", async () => {
    mocks.worker.mockResolvedValue({ handled: true, result: { ok: 1 } });
    const { handle } = setup();
    await expect(handle(request(METHOD.WORKER_INVOKE, { worker_id: "w" }))).resolves.toEqual({
      ok: 1,
    });

    const missing = setup({ definition: () => Promise.resolve(null) });
    await expect(missing.handle(request(METHOD.WORKER_INVOKE))).rejects.toMatchObject({
      code: DENIED,
    });
  });
});

describe("starter_view.apply", () => {
  it("缺用户激活时拒绝，不执行", async () => {
    const { deps, handle } = setup();
    await expect(handle(request(METHOD.STARTER_VIEW_APPLY))).rejects.toMatchObject({
      code: ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    expect(deps.apply).not.toHaveBeenCalled();
  });

  it("只把会话 instanceId 交给执行方，页面带的 card_id、action 一律不传", async () => {
    const { deps, handle } = setup();
    const params = { user_activated: true, card_id: "other", action: "send", plugin_id: "x" };
    await expect(handle(request(METHOD.STARTER_VIEW_APPLY, params))).resolves.toEqual({
      action: "fill",
    });
    expect(deps.apply).toHaveBeenCalledWith(INSTANCE);
    expect(vi.mocked(deps.apply).mock.calls[0]).toHaveLength(1);
  });
});

describe("放行名单", () => {
  it("与 Rust STARTER_VIEW_ALLOWED_METHODS 逐项一致", () => {
    expect([...STARTER_VIEW_ALLOWED_METHODS]).toEqual([
      "bridge.ready",
      "host.theme_changed",
      "host.locale_changed",
      "worker.invoke",
      "worker.status",
      "worker.cancel",
      "storage.get",
      "ui.report_crash",
      "ui.close",
      "starter_view.apply",
    ]);
  });
});

describe("拒绝", () => {
  const DENIED_METHODS = [
    METHOD.CHAT_INSERT_CHIP,
    METHOD.CHAT_CHIP_DRAG,
    METHOD.AGENT_TRIGGER,
    METHOD.AGENT_LITE_SEND,
    METHOD.UI_SET_TITLE,
    METHOD.UI_REQUEST_PLACEMENT,
    METHOD.UI_OPEN_EXTERNAL,
    METHOD.CONTEXT_PUBLISH,
    METHOD.EVENTS_EMIT,
    METHOD.SURFACE_POST_MESSAGE,
    METHOD.WINDOW_OPEN,
    METHOD.STORAGE_SET,
  ];

  it.each(DENIED_METHODS)("%s → PERMISSION_DENIED，不调宿主", async (method) => {
    const { handle, deps } = setup();
    const params = { user_activated: true, key: "k", value: 1, title: "x", message: "hi" };

    // 浮层的真实入口：统一裁决的方法交 router，其余交 handler，都要拒绝。
    const routed = dispatchPluginSurfaceRequest(request(method, params), {
      handler: handle,
      router: starterViewMethodRouter,
    });
    await expect(routed).rejects.toMatchObject({ code: DENIED });
    // 直接交给 handler 也拒绝：不依赖派发层先拦。
    await expect(handle(request(method, params))).rejects.toMatchObject({ code: DENIED });

    expect(mocks.invokeCmd).not.toHaveBeenCalled();
    expect(mocks.getValue).not.toHaveBeenCalled();
    expect(mocks.worker).not.toHaveBeenCalled();
    expect(deps.apply).not.toHaveBeenCalled();
    expect(deps.onClose).not.toHaveBeenCalled();
  });

  it("未知方法同样拒绝", async () => {
    const { handle } = setup();
    await expect(handle(request("no.such.method"))).rejects.toMatchObject({ code: DENIED });
  });
});
