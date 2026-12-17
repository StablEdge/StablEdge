/**
 * `agent.lite.run` 事件出口：载荷转换、只发给发起这一轮且持有 `agent.lite` 的界面实例、
 * 不在主窗口里的实例交给窗口中继线的转发（契约 §4.1、第 10 节第 3、5、13、20、24 条）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_EVENT,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  emitPluginAgentLiteRunEvent,
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PLUGIN_AGENT_LITE_RUN_PHASE as PHASE,
  type PluginAgentLiteRunEvent,
} from "../../plugin-agent-lite";
import type { PluginSurfaceContext } from "../surface/pluginSurfaceTypes";
import { AGENT_LITE_RUN_FAILED_MESSAGE } from "./constants";
import {
  agentLiteRunEventPayload,
  installAgentLiteEventSink,
  installAgentLiteRemoteEventForwarder,
} from "./eventSink";

const registry = vi.hoisted(() => ({ list: vi.fn(), post: vi.fn() }));
vi.mock("../surface/pluginSurfaceRegistry", () => ({
  listPluginSurfaces: registry.list,
  postPluginSurfaceEvent: registry.post,
}));

const sessions = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ sessions: sessions.current }) },
}));

const BASE = { runId: "run-1", threadId: "thread-1" };
const WIRE = { run_id: "run-1", thread_id: "thread-1" };
const STARTED: PluginAgentLiteRunEvent = { ...BASE, phase: PHASE.STARTED };
const PLUGIN = "demo.notes";

function surfaceContext(
  instanceId: string,
  surfaceKind: PluginSurfaceContext["surfaceKind"],
  workspaceId = "main",
  pluginId = PLUGIN,
): PluginSurfaceContext {
  return { pluginId, workspaceId, instanceId, surfaceKind };
}

function panel(instanceId: string, capabilities: string[], workspaceId = "main") {
  return {
    session: { instance_id: instanceId, plugin_id: PLUGIN, workspace_id: workspaceId },
    definition: { capabilities },
  };
}

async function emit(instanceId: string, event: PluginAgentLiteRunEvent = STARTED): Promise<void> {
  emitPluginAgentLiteRunEvent(instanceId, event);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const pageCapabilities = vi.fn<(pluginId: string, workspaceId: string) => string[] | null>();
const remote = vi.fn();
let uninstall: Array<() => void> = [];

beforeEach(() => {
  vi.clearAllMocks();
  sessions.current = {};
  registry.list.mockReturnValue([]);
  pageCapabilities.mockReturnValue(null);
  uninstall = [installAgentLiteEventSink({ pageCapabilities })];
});

afterEach(() => {
  for (const dispose of uninstall) dispose();
});

describe("载荷转换", () => {
  it.each([PHASE.QUEUED, PHASE.STARTED, PHASE.STOPPED])("%s 只有三个基本字段", (phase) => {
    expect(agentLiteRunEventPayload({ ...BASE, phase })).toEqual({ ...WIRE, phase });
  });

  it("delta / tool / waiting 的字段换成 snake_case", () => {
    expect(agentLiteRunEventPayload({ ...BASE, phase: PHASE.DELTA, text: "你好" })).toEqual({
      ...WIRE,
      phase: "delta",
      text: "你好",
    });
    expect(
      agentLiteRunEventPayload({
        ...BASE,
        phase: PHASE.TOOL,
        toolName: "web_search",
        status: "finished",
      }),
    ).toEqual({ ...WIRE, phase: "tool", tool_name: "web_search", status: "finished" });
    expect(agentLiteRunEventPayload({ ...BASE, phase: PHASE.WAITING, reason: "approval" })).toEqual(
      { ...WIRE, phase: "waiting", reason: "approval" },
    );
  });

  it("completed 带全文；有用量才带 usage.total_tokens", () => {
    expect(agentLiteRunEventPayload({ ...BASE, phase: PHASE.COMPLETED, text: "完成" })).toEqual({
      ...WIRE,
      phase: "completed",
      text: "完成",
    });
    expect(
      agentLiteRunEventPayload({
        ...BASE,
        phase: PHASE.COMPLETED,
        text: "完成",
        usage: { totalTokens: 321 },
      }),
    ).toEqual({ ...WIRE, phase: "completed", text: "完成", usage: { total_tokens: 321 } });
  });

  it("failed 的 code 和 message 是固定值，不带上游原文、错误种类和 details", () => {
    const payload = agentLiteRunEventPayload({
      ...BASE,
      phase: PHASE.FAILED,
      kind: KIND.REJECTED,
      message: "upstream 500: quota exceeded for key sk-abc",
      details: { reason: "send_rejected", hostErrorCode: "CHAT_STREAM_BUSY" },
    });

    expect(payload).toEqual({
      ...WIRE,
      phase: "failed",
      code: ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED,
      message: AGENT_LITE_RUN_FAILED_MESSAGE,
    });
  });

  it("rejected 的 code 按错误种类映射，不带 details", () => {
    const payload = agentLiteRunEventPayload({
      ...BASE,
      phase: PHASE.REJECTED,
      kind: KIND.MODEL_NOT_ALLOWED,
      message: "Model is not allowed for this user",
      details: { reason: "model_not_authorized" },
    });

    expect(payload).toEqual({
      ...WIRE,
      phase: "rejected",
      code: ERROR.PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED,
      message: "Model is not allowed for this user",
    });
  });
});

describe("主窗口里的实例按授权投递", () => {
  it("侧栏面板持有 agent.lite：只发给发起这一轮的实例", async () => {
    registry.list.mockReturnValue([
      surfaceContext("inst-a", "workspace"),
      surfaceContext("inst-b", "workspace", "other"),
    ]);
    sessions.current = {
      a: panel("inst-a", ["ui.workspace", "agent.lite"]),
      b: panel("inst-b", ["ui.workspace", "agent.lite"], "other"),
    };

    await emit("inst-a");

    expect(registry.post).toHaveBeenCalledExactlyOnceWith(
      "inst-a",
      PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN,
      { ...WIRE, phase: "started" },
    );
  });

  it("侧栏面板只有 agent.trigger、没有 agent.lite：收不到事件", async () => {
    registry.list.mockReturnValue([surfaceContext("inst-a", "workspace")]);
    sessions.current = { a: panel("inst-a", ["ui.workspace", "agent.trigger"]) };

    await emit("inst-a");

    expect(registry.post).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  });

  it("开发预览实例（界面种类同侧栏面板，但不在面板的实例登记里）收不到事件", async () => {
    registry.list.mockReturnValue([surfaceContext("preview-inst", "workspace")]);
    sessions.current = { a: panel("inst-a", ["ui.workspace", "agent.lite"]) };

    await emit("preview-inst");

    expect(registry.post).not.toHaveBeenCalled();
  });

  it("面板登记里的实例 id 对上了、插件或 workspace 对不上：不投递", async () => {
    sessions.current = { a: panel("inst-a", ["agent.lite"]) };

    registry.list.mockReturnValue([surfaceContext("inst-a", "workspace", "main", "other.plugin")]);
    await emit("inst-a");
    registry.list.mockReturnValue([surfaceContext("inst-a", "workspace", "elsewhere")]);
    await emit("inst-a");

    expect(registry.post).not.toHaveBeenCalled();
  });

  it("整页按插件 id 和 workspace id 取授权：有 agent.lite 才投递，目录里没有就丢", async () => {
    registry.list.mockReturnValue([surfaceContext("page-inst", "page", "board")]);

    pageCapabilities.mockReturnValue(["ui.page", "agent.lite"]);
    await emit("page-inst");
    pageCapabilities.mockReturnValue(["ui.page"]);
    await emit("page-inst");
    pageCapabilities.mockReturnValue(null);
    await emit("page-inst");

    expect(pageCapabilities).toHaveBeenCalledWith(PLUGIN, "board");
    expect(registry.post).toHaveBeenCalledOnce();
  });

  it.each(["editor", "window"] as const)("%s 种类的本窗口实例一律不投递", async (kind) => {
    registry.list.mockReturnValue([surfaceContext("inst-x", kind)]);
    pageCapabilities.mockReturnValue(["agent.lite"]);
    sessions.current = { a: panel("inst-x", ["agent.lite"]) };

    await emit("inst-x");

    expect(registry.post).not.toHaveBeenCalled();
  });
});

describe("不在主窗口里的实例", () => {
  it("装了远端转发：把转换好的载荷交给它，本窗口不投递", async () => {
    uninstall.push(installAgentLiteRemoteEventForwarder(remote));

    await emit("window-inst", { ...BASE, phase: PHASE.DELTA, text: "你好" });

    expect(remote).toHaveBeenCalledExactlyOnceWith("window-inst", {
      ...WIRE,
      phase: "delta",
      text: "你好",
    });
    expect(registry.post).not.toHaveBeenCalled();
  });

  it("没装转发、或转发已卸载：事件丢弃", async () => {
    await emit("window-inst");
    const dispose = installAgentLiteRemoteEventForwarder(remote);
    dispose();
    await emit("window-inst");

    expect(remote).not.toHaveBeenCalled();
  });

  it("卸载函数只卸掉自己装的那个转发", async () => {
    const first = vi.fn();
    const disposeFirst = installAgentLiteRemoteEventForwarder(first);
    uninstall.push(installAgentLiteRemoteEventForwarder(remote));
    disposeFirst();

    await emit("window-inst");

    expect(first).not.toHaveBeenCalled();
    expect(remote).toHaveBeenCalledOnce();
  });

  it("出口卸载后不再投递", async () => {
    registry.list.mockReturnValue([surfaceContext("inst-a", "workspace")]);
    sessions.current = { a: panel("inst-a", ["agent.lite"]) };
    for (const dispose of uninstall) dispose();

    await emit("inst-a");

    expect(registry.post).not.toHaveBeenCalled();
  });
});
