import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { PluginTopbarSurface } from "./PluginTopbarSurface";
import type { PluginTopbarItemDefinition } from "./pluginTopbarModel";

const SESSION = {
  plugin_id: "com.example.demo",
  item_id: "metrics",
  instance_id: "instance-1",
  nonce: "nonce-1",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/topbar.html",
  expires_at: Math.floor(Date.now() / 1000) + 600,
};
const IDENTITY = {
  user_id: "user-123",
  tenant_id: "tenant-456",
  device_id: "device-789",
};

const APP_LOCALE = "zh-CN";
const PLUGIN_I18N = {
  default_locale: "en",
  languages: [
    { locale: "en", display_name: "Demo" },
    { locale: "zh", display_name: "演示" },
  ],
};

const { invokeCmd, invokePluginWorker, invokeHostService, fetchPluginI18nMessages } = vi.hoisted(
  () => ({
    invokeCmd: vi.fn(),
    invokePluginWorker: vi.fn(),
    invokeHostService: vi.fn(),
    fetchPluginI18nMessages: vi.fn(),
  }),
);

vi.mock("../../platform/invoke", () => ({ invokeCmd, isTauriRuntime: () => false }));
vi.mock("../../platform/pluginWorkers", () => ({ invokePluginWorker }));
vi.mock("../../platform/pluginWorkspace", () => ({
  closePluginWorkspace: vi.fn(),
  fetchPluginI18nMessages,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: APP_LOCALE } }),
}));
vi.mock("../plugin-workspace/pluginHostServiceBridge", () => ({
  invokePluginHostServiceFromBridge: invokeHostService,
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => true,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({ theme: "dark" }),
}));

function item(overrides: Record<string, unknown> = {}): PluginTopbarItemDefinition {
  return {
    pluginId: "com.example.demo",
    pluginVersion: "1.0.0",
    pluginName: "Demo",
    hasIcon: false,
    i18n: PLUGIN_I18N,
    workerPolicy: "sandbox",
    contribution: {
      id: "metrics",
      side: "left",
      label: "CPU --",
      priority: 50,
      entrypoint: "payload/ui/topbar.html",
      bridge_version: "1.0",
      min_width: 145,
      max_width: 280,
      refresh_seconds: 15,
      ...overrides,
    },
  } as PluginTopbarItemDefinition;
}

/** 挂载 surface 并等 iframe 就绪，返回 iframe 与它收到的 postMessage 列表。 */
async function mountSurface(definition = item()) {
  const view = render(<PluginTopbarSurface item={definition} />);
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    if (!found) throw new Error("surface iframe is not mounted");
    return found;
  });
  const posted: unknown[] = [];
  const contentWindow = { postMessage: (message: unknown) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", {
    configurable: true,
    get: () => contentWindow,
  });
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  return { frame, posted, contentWindow };
}

/** 模拟插件页面经 bridge 发起一次调用，返回宿主回给它的那条报文。 */
async function callBridge(
  contentWindow: object,
  posted: unknown[],
  method: string,
  params: Record<string, unknown> = {},
) {
  const requestId = `req-${method}-${posted.length}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: contentWindow as MessageEventSource,
        data: {
          protocol_version: "1.0",
          instance_id: SESSION.instance_id,
          nonce: SESSION.nonce,
          request_id: requestId,
          method,
          params,
        },
      }),
    );
  });
  return await waitFor(() => {
    const reply = posted.find(
      (message) => (message as { request_id?: string }).request_id === requestId,
    );
    if (!reply) throw new Error(`no bridge reply for ${method}`);
    return reply as { ok: boolean; result?: unknown; error?: { code: string; message: string } };
  });
}

describe("plugin topbar surface bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchPluginI18nMessages.mockResolvedValue({ locale: "zh", messages: {} });
    invokeCmd.mockImplementation((command: string) =>
      Promise.resolve(command === "auth_get_active_identity" ? IDENTITY : SESSION),
    );
  });

  it("keeps the surface session when the window loses focus", async () => {
    const { closePluginWorkspace } = await import("../../platform/pluginWorkspace");
    const { frame } = await mountSurface();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(frame.isConnected).toBe(true);
    expect(closePluginWorkspace).not.toHaveBeenCalled();
  });

  it("serves the plugin package entrypoint over the loopback session URL", async () => {
    const { frame } = await mountSurface();
    expect(frame.getAttribute("src")).toBe(SESSION.url);
    expect(frame.getAttribute("sandbox")).toContain("allow-scripts");
  });

  it("resolves ready() with the host theme and locale", async () => {
    const { posted, contentWindow } = await mountSurface();
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({ theme: "dark", user: IDENTITY });
  });

  it("loads the plugin's own messages for the locale resolved from its manifest", async () => {
    fetchPluginI18nMessages.mockResolvedValue({
      locale: "zh",
      messages: { "cpu.label": "处理器" },
    });
    const { posted, contentWindow } = await mountSurface();
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(fetchPluginI18nMessages).toHaveBeenCalledWith("com.example.demo", "zh");
    expect(reply.result).toMatchObject({ locale: "zh", messages: { "cpu.label": "处理器" } });
  });

  it("falls back to empty messages with the resolved locale when loading fails", async () => {
    fetchPluginI18nMessages.mockRejectedValue(new Error("missing bundle"));
    const { posted, contentWindow } = await mountSurface();
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({ locale: "zh", messages: {} });
  });

  it("passes the app locale through when the plugin declares no languages", async () => {
    fetchPluginI18nMessages.mockRejectedValue(new Error("missing bundle"));
    const definition = item();
    definition.i18n = null;
    const { posted, contentWindow } = await mountSurface(definition);
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(fetchPluginI18nMessages).toHaveBeenCalledWith("com.example.demo", APP_LOCALE);
    expect(reply.result).toMatchObject({ locale: APP_LOCALE, messages: {} });
  });

  it("returns worker output through worker.invoke when the item declares a worker", async () => {
    invokePluginWorker.mockResolvedValue({
      request_id: "worker-request",
      result_json: JSON.stringify({ cpu_percent: 42 }),
      duration_ms: 7,
      service_id: null,
    });
    const { posted, contentWindow } = await mountSurface(item({ worker: "metrics-worker" }));
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "metrics-worker",
      operation: "sample",
      input: null,
    });
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({ output: { cpu_percent: 42 }, duration_ms: 7 });
    expect(invokePluginWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "sample",
        policy: "sandbox",
        caller: expect.objectContaining({
          workspace_id: "metrics",
          workspace_instance_id: "instance-1",
        }),
      }),
    );
  });

  it("rejects worker.invoke for a worker the item never declared", async () => {
    const { posted, contentWindow } = await mountSurface(item({ worker: "metrics-worker" }));
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "someone-elses-worker",
      operation: "sample",
    });
    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe("PLUGIN_WORKSPACE_PERMISSION_DENIED");
    expect(invokePluginWorker).not.toHaveBeenCalled();
  });

  it("uses the trusted policy explicitly approved at install time", async () => {
    invokePluginWorker.mockResolvedValue({
      request_id: "worker-request",
      result_json: "{}",
      duration_ms: 1,
      service_id: null,
    });
    const definition = item({ worker: "metrics-worker" });
    definition.workerPolicy = "trusted";
    const { posted, contentWindow } = await mountSurface(definition);
    await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "metrics-worker",
      operation: "sample",
    });
    expect(invokePluginWorker).toHaveBeenCalledWith(expect.objectContaining({ policy: "trusted" }));
  });

  it("requests unrestricted for a dev_unrestricted worker", async () => {
    invokePluginWorker.mockResolvedValue({
      request_id: "worker-request",
      result_json: "{}",
      duration_ms: 1,
      service_id: null,
    });
    const definition = item({ worker: "local-worker" });
    definition.workerPolicy = "unrestricted";
    const { posted, contentWindow } = await mountSurface(definition);
    await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "local-worker",
      operation: "sample",
    });
    expect(invokePluginWorker).toHaveBeenCalledWith(
      expect.objectContaining({ policy: "unrestricted" }),
    );
  });

  it("forwards the broker denial code to the plugin when the policy is not granted", async () => {
    invokePluginWorker.mockRejectedValue(
      Object.assign(new Error("not granted"), {
        code: "PLUGIN_WORKER_POLICY_DENIED",
        retryable: false,
      }),
    );
    const definition = item({ worker: "local-worker" });
    definition.workerPolicy = "unrestricted";
    const { posted, contentWindow } = await mountSurface(definition);
    const reply = await callBridge(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, {
      worker_id: "local-worker",
      operation: "sample",
    });
    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe("PLUGIN_WORKER_POLICY_DENIED");
  });

  it("routes host service calls so packaged UIs need no network access", async () => {
    invokeHostService.mockResolvedValue({ cpu_percent: 11, memory_percent: 22 });
    const { posted, contentWindow } = await mountSurface();
    const reply = await callBridge(
      contentWindow,
      posted,
      PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE,
      { service_id: "host.system_metrics", method: "sample", params: {} },
    );
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({ cpu_percent: 11 });
    expect(invokeHostService).toHaveBeenCalledWith("com.example.demo", expect.anything());
  });

  it("pushes the host theme into the surface once it is loaded", async () => {
    const { posted } = await mountSurface();
    await waitFor(() => {
      expect(
        posted.some(
          (message) =>
            (message as { event?: string }).event === PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED &&
            (message as { payload?: { theme?: string } }).payload?.theme === "dark",
        ),
      ).toBe(true);
    });
  });

  it("ignores bridge messages that do not come from the surface frame", async () => {
    const { posted } = await mountSurface();
    const before = posted.length;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: window as MessageEventSource,
          data: {
            protocol_version: "1.0",
            instance_id: SESSION.instance_id,
            nonce: SESSION.nonce,
            request_id: "spoofed-request",
            method: PLUGIN_WORKSPACE_METHOD.BRIDGE_READY,
            params: {},
          },
        }),
      );
    });
    expect(posted.length).toBe(before);
  });
});
