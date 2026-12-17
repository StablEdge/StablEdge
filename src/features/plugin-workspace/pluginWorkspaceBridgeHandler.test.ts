/**
 * 侧栏面板处理器里 Agent 方法的接线（Q459 接口契约 §1、§3.6）：`agent.lite.*` 在数据桥之前分发，
 * `agent.trigger` 从数据桥进，两条路最后都走到同一个发送引擎。引擎换成替身；入口本身的行为见
 * agentLite/ 下的用例。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import type { PluginAgentLiteSendRequest } from "../plugin-agent-lite";
import { usePluginActivationStore } from "./pluginActivationStore";
import { createPluginWorkspaceBridgeHandler } from "./pluginWorkspaceBridgeHandler";
import type { PluginSurfaceRequest } from "./surface/pluginSurfaceTypes";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

const engine = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../plugin-agent-lite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugin-agent-lite")>()),
  sendPluginAgentLite: engine.send,
}));

const chat = vi.hoisted(() => ({ state: { activeThreadId: "t-active" as string | null } }));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => chat.state,
    setState: vi.fn(),
    subscribe: () => () => undefined,
  },
}));

const sessions = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ sessions: sessions.current }) },
}));

const LEAF = "plugin:demo.notes:main";
const INSTANCE = "inst-1";
const ORIGIN = { pluginId: "demo.notes", instanceId: INSTANCE, surfaceKind: "workspace" };

function panel(capabilities: string[], snapshotVersion: number | null = null) {
  return {
    session: {
      plugin_id: "demo.notes",
      workspace_id: "main",
      instance_id: INSTANCE,
      placement: "replace_editor",
    },
    definition: { pluginId: "demo.notes", pluginVersion: "1.2.0", capabilities, workers: [] },
    titleOverride: null,
    dirty: false,
    snapshotVersion,
  };
}

function call(method: string, params: Record<string, unknown> = {}, instanceId = INSTANCE) {
  const handle = createPluginWorkspaceBridgeHandler({
    pendingWorkerRequests: new Set(),
    pendingCaptures: new Map(),
    language: () => "zh-CN",
    filesLabels: () => ({ exportTitle: "", openTitle: "", allowedFilesFilter: "" }),
  });
  return handle({
    envelope: {
      protocol_version: "1.0",
      instance_id: instanceId,
      nonce: "nonce",
      request_id: `request-${method}`,
      method,
      params,
    },
    context: { pluginId: "demo.notes", workspaceId: "main", instanceId, surfaceKind: "workspace" },
  } as PluginSurfaceRequest);
}

function sent(): PluginAgentLiteSendRequest {
  return engine.send.mock.calls[0][0] as PluginAgentLiteSendRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  invokeCmd.mockResolvedValue(null);
  engine.send.mockResolvedValue({ runId: "run-1", threadId: "t1", queued: false });
  chat.state = { activeThreadId: "t-active" };
  sessions.current = { [LEAF]: panel(["ui.workspace", "agent.lite", "agent.trigger"]) };
  usePluginActivationStore.setState({ surfaceAnchors: { [LEAF]: "t1" }, activatedByThread: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("agent.lite.*", () => {
  it("send：来源是这块面板，「当前对话」锚在面板锚定的对话上", async () => {
    await expect(call(METHOD.AGENT_LITE_SEND, { message: "帮我整理" })).resolves.toEqual({
      run_id: "run-1",
      thread_id: "t1",
      queued: false,
    });

    expect(sent()).toMatchObject({ origin: ORIGIN, message: "帮我整理", anchorThreadId: "t1" });
    expect(sent().onThreadReady).toBeTypeOf("function");
  });

  it("面板没有 agent.lite 权限：拒绝", async () => {
    sessions.current = { [LEAF]: panel(["ui.workspace", "agent.trigger"]) };

    await expect(call(METHOD.AGENT_LITE_SEND, { message: "hi" })).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    expect(engine.send).not.toHaveBeenCalled();
  });

  it("实例已不在面板登记里（面板关了、迟到的请求）：拒绝", async () => {
    await expect(call(METHOD.AGENT_LITE_SEND, { message: "hi" }, "inst-old")).rejects.toMatchObject(
      { code: ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE },
    );
    expect(engine.send).not.toHaveBeenCalled();
  });
});

describe("agent.trigger", () => {
  it("走同一个引擎发到面板锚定的对话；没发布过快照也受理，只是不带工作区绑定", async () => {
    await expect(call(METHOD.AGENT_TRIGGER, { message: "看一下" })).resolves.toEqual({
      trigger_id: "run-1",
      thread_id: "t1",
      sent: true,
    });

    expect(sent()).toMatchObject({
      origin: ORIGIN,
      message: "看一下",
      thread: { kind: "current" },
      anchorThreadId: "t1",
    });
    expect(sent()).not.toHaveProperty("pluginBindings");
  });

  it("发布过快照：带这块面板的工作区绑定", async () => {
    sessions.current = { [LEAF]: panel(["ui.workspace", "agent.trigger"], 4) };

    await call(METHOD.AGENT_TRIGGER, { message: "看一下" });

    expect(sent().pluginBindings).toEqual([
      expect.objectContaining({ instance_id: INSTANCE, snapshot_version: 4 }),
    ]);
  });

  it("面板锚在草稿上：锚点传 null，由引擎新建对话", async () => {
    usePluginActivationStore.setState({ surfaceAnchors: {} });
    chat.state.activeThreadId = null;

    await call(METHOD.AGENT_TRIGGER, { message: "看一下" });

    expect(sent().anchorThreadId).toBeNull();
  });

  it("面板没有 agent.trigger 权限：拒绝", async () => {
    sessions.current = { [LEAF]: panel(["ui.workspace", "agent.lite"]) };

    await expect(call(METHOD.AGENT_TRIGGER, { message: "hi" })).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      message: "agent.trigger capability is not granted",
    });
    expect(engine.send).not.toHaveBeenCalled();
  });
});
