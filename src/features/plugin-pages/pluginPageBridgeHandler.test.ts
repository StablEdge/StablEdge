/**
 * 整页里的 Agent 接口（Q459 接口契约 §1、第 10 节第 10 条）：只放开 `agent.lite.*` 与 `agent.trigger`，
 * 不支持截图附件；截图完成、发布上下文、插件事件照旧拒绝；下发的授权清单里 `agent.*` 只留这两项。
 * 发送引擎换成替身。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import type { PluginSurfaceRequest } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { pluginPageCapabilities, pluginPageGrantedPermissions } from "./pluginPageAgent";
import { createPluginPageBridgeHandler } from "./pluginPageBridgeHandler";
import type { PluginPageEntry, PluginSurfaceCatalog } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

const engine = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../plugin-agent-lite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugin-agent-lite")>()),
  sendPluginAgentLite: engine.send,
}));

vi.mock("../../platform/pluginIdentity", () => ({
  readPluginHostIdentity: vi.fn().mockResolvedValue(null),
}));
vi.mock("../plugin-workspace/pluginWorkspaceLabels", () => ({
  loadPluginMessages: vi.fn().mockResolvedValue({}),
}));

const PLUGIN = "demo.notes";
const INSTANCE = "page-inst";
const ALL_AGENT = ["agent.lite", "agent.trigger", "agent.context", "agent.events", "agent.capture"];
const CAPTURE = { capture_blob_id: "blob-1", capture_provider_id: "shot" };

const SESSION: PluginWorkspaceSession = {
  plugin_id: PLUGIN,
  workspace_id: "board",
  instance_id: INSTANCE,
  nonce: "nonce",
  placement: "replace_editor",
  title: "Board",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  expires_at: 0,
};

function pageEntry(capabilities: string[], workspaceId = "board"): PluginPageEntry {
  return {
    key: `${PLUGIN}:${workspaceId}`,
    workspace: { pluginId: PLUGIN, capabilities, workers: [], workspace: { id: workspaceId } },
  } as unknown as PluginPageEntry;
}

function handler(capabilities: string[]) {
  const handle = createPluginPageBridgeHandler({
    entry: pageEntry(capabilities),
    session: SESSION,
    pendingWorkerRequests: new Set(),
    language: () => "zh-CN",
    isDark: () => false,
    filesLabels: () => ({ exportTitle: "", openTitle: "", allowedFilesFilter: "" }),
    onTitle: vi.fn(),
    onClose: vi.fn(),
  });
  return (method: string, params: Record<string, unknown> = {}) =>
    handle({
      envelope: {
        protocol_version: "1.0",
        instance_id: INSTANCE,
        nonce: "nonce",
        request_id: `request-${method}`,
        method,
        params,
      },
      context: {
        pluginId: PLUGIN,
        workspaceId: "board",
        instanceId: INSTANCE,
        surfaceKind: "page",
      },
    } as PluginSurfaceRequest);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  invokeCmd.mockResolvedValue(null);
  engine.send.mockResolvedValue({ runId: "run-1", threadId: "thread-1", queued: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("整页放开的两类方法", () => {
  it("agent.lite.send：来源是整页实例；不带锚点、工作区绑定和回调（当前对话＝主窗口活动对话）", async () => {
    const call = handler(["ui.page", ...ALL_AGENT]);

    await expect(call(METHOD.AGENT_LITE_SEND, { message: "帮我整理" })).resolves.toEqual({
      run_id: "run-1",
      thread_id: "thread-1",
      queued: false,
    });
    expect(engine.send).toHaveBeenCalledExactlyOnceWith({
      origin: { pluginId: PLUGIN, instanceId: INSTANCE, surfaceKind: "page" },
      message: "帮我整理",
    });
  });

  it("agent.trigger：发到当前对话，返回旧形状，审计记整页实例", async () => {
    const call = handler(["ui.page", "agent.trigger"]);

    await expect(call(METHOD.AGENT_TRIGGER, { message: "hi" })).resolves.toEqual({
      trigger_id: "run-1",
      thread_id: "thread-1",
      sent: true,
    });
    expect(engine.send).toHaveBeenCalledExactlyOnceWith({
      origin: { pluginId: PLUGIN, instanceId: INSTANCE, surfaceKind: "page" },
      message: "hi",
      thread: { kind: "current" },
    });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT, {
      request: {
        instance_id: INSTANCE,
        trigger_id: "run-1",
        thread_id: "thread-1",
        has_capture: false,
      },
    });
  });

  it.each([METHOD.AGENT_LITE_SEND, METHOD.AGENT_TRIGGER])(
    "%s 带截图被拒，授予了 agent.capture 也一样",
    async (method) => {
      const call = handler(["ui.page", ...ALL_AGENT]);

      await expect(call(method, { message: "hi", ...CAPTURE })).rejects.toMatchObject({
        code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      });
      expect(engine.send).not.toHaveBeenCalled();
    },
  );

  it("没有对应权限时被拒：两项权限各管各的", async () => {
    const onlyTrigger = handler(["ui.page", "agent.trigger"]);
    const onlyLite = handler(["ui.page", "agent.lite"]);
    const denied = { code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED };

    await expect(onlyTrigger(METHOD.AGENT_LITE_SEND, { message: "hi" })).rejects.toMatchObject(
      denied,
    );
    await expect(onlyTrigger(METHOD.AGENT_LITE_THREADS_LIST)).rejects.toMatchObject(denied);
    await expect(onlyLite(METHOD.AGENT_TRIGGER, { message: "hi" })).rejects.toMatchObject(denied);
    expect(engine.send).not.toHaveBeenCalled();
  });
});

describe("整页照旧不可用的 Agent 方法", () => {
  it("截图完成、发布上下文、插件事件：授予了权限也拒绝，不调宿主", async () => {
    const call = handler(["ui.page", ...ALL_AGENT]);

    for (const method of [METHOD.UI_CAPTURE_COMPLETE, METHOD.CONTEXT_PUBLISH, METHOD.EVENTS_EMIT]) {
      await expect(call(method, { snapshot: {}, name: "ping" }), method).rejects.toMatchObject({
        code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      });
    }
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});

describe("授权清单", () => {
  it("agent.* 里只留 agent.lite 和 agent.trigger，其余权限原样", () => {
    expect(pluginPageGrantedPermissions(["ui.page", "storage.kv", ...ALL_AGENT])).toEqual([
      "ui.page",
      "storage.kv",
      "agent.lite",
      "agent.trigger",
    ]);
    expect(pluginPageGrantedPermissions(["ui.page", "agent.capture"])).toEqual(["ui.page"]);
  });

  it("bridge.ready 下发的 granted_permissions 用的就是这份清单", async () => {
    const call = handler(["ui.page", "storage.kv", ...ALL_AGENT]);

    await expect(call(METHOD.BRIDGE_READY)).resolves.toMatchObject({
      plugin_id: PLUGIN,
      instance_id: INSTANCE,
      granted_permissions: ["ui.page", "storage.kv", "agent.lite", "agent.trigger"],
    });
  });

  it("事件出口查整页授权：按插件 id 和 workspace id 到整页目录里取，目录里没有返回 null", () => {
    const catalog: PluginSurfaceCatalog = {
      pages: [pageEntry(["ui.page", "agent.lite"]), pageEntry(["ui.page"], "plain")],
      profileItems: [],
    };
    usePluginSurfaceCatalogStore.setState({ catalog });

    expect(pluginPageCapabilities(PLUGIN, "board")).toEqual(["ui.page", "agent.lite"]);
    expect(pluginPageCapabilities(PLUGIN, "plain")).toEqual(["ui.page"]);
    expect(pluginPageCapabilities(PLUGIN, "gone")).toBeNull();
    expect(pluginPageCapabilities("other.plugin", "board")).toBeNull();
  });
});
