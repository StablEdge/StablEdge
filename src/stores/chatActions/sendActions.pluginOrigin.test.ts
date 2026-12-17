/**
 * 插件来源轮次（Q459 契约 §3.1 规则 1、§6）走完整发送链路（sendActions → sendDispatch）后的请求体：
 * 任何对话档位都强制 Lite、不碰暂存切档与挂起边界、sidecar 拒收的字段一律不带；
 * 不带 pluginOrigin 时与以前完全一致。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("./streamRecovery", () => ({
  attachStreamListener: vi.fn(async () => undefined),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));

import type { PluginOriginRef } from "../../entities/chat/pluginOrigin";
import type {
  ChatSegment,
  PendingCacheBoundary,
  SendMessageOptions,
  StoredPlan,
  UiChatMode,
} from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import type { ChatSet } from "./actionTypes";
import { createSendActions } from "./sendActions";

const MODEL = "chat-model";
const THREAD = "thread-target";
const ORIGIN: PluginOriginRef = {
  pluginId: "demo.notes",
  instanceId: "inst-1",
  runId: "run-1",
  surfaceKind: "page",
};
const BOUNDARY: PendingCacheBoundary = {
  reason: "mode_switch",
  modeSignature: "agent:complex",
  usageSegmentId: "seg-2",
  baseCacheEpoch: 1,
  fromMode: "agent",
  toMode: "complex",
};
const PLAN: StoredPlan = { plan_id: "p1", title: "t", summary: "", todos: [] };

interface SetupOptions {
  mode?: UiChatMode;
  staged?: boolean;
  boundary?: boolean;
}

function setup({ mode, staged, boundary }: SetupOptions = {}) {
  const state = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] as ChatSegment[] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    modeByThread: mode ? { [THREAD]: mode } : {},
    explicitModeByThread: {},
    stagedModeByThread: staged ? { [THREAD]: { fromMode: "chat", abandonConfirmed: false } } : {},
    pendingModeBoundaryByThread: boundary ? { [THREAD]: BOUNDARY } : {},
    modeTransitioningByThread: {},
    threads: [{ id: THREAD, title: "existing", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
    createThread: vi.fn(),
  } as unknown as ChatState;
  const set: ChatSet = (update) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  Object.assign(state, { sendMessage: actions.sendMessage });
  return { state, actions };
}

const sentRequest = () => {
  const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
  return (call?.[1] as { request: Record<string, unknown> } | undefined)?.request;
};

async function send(
  extra: Partial<SendMessageOptions>,
  setupOptions: SetupOptions = {},
): Promise<{ state: ChatState; request: Record<string, unknown> }> {
  const { state, actions } = setup(setupOptions);
  actions.sendMessage({ threadId: THREAD, content: "插件发来的话", modelKey: MODEL, ...extra });
  await vi.waitFor(() => expect(sentRequest()).toBeDefined());
  return { state, request: sentRequest() ?? {} };
}

function userSegment(state: ChatState): ChatSegment | undefined {
  return state.segmentsByThread[THREAD]?.find((segment) => segment.segType === "user");
}

async function resetSendEnv(): Promise<void> {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useModelStore.setState({
    models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
    selectedModelKey: MODEL,
    catalogStatus: "ready",
  });
}

function expectLiteRequest(request: Record<string, unknown>): void {
  expect(request.chat_mode).toBe("agent");
  expect(request.harness).toBe(false);
  expect(request.task_builder).toBeFalsy();
  expect(request.focus).toBeUndefined();
  expect(request.mode_signature).toBe("agent:lite");
  expect(request.mode_boundary).toBeUndefined();
  expect(request.plugin_origin).toEqual({
    plugin_id: "demo.notes",
    instance_id: "inst-1",
    run_id: "run-1",
    surface_kind: "page",
  });
}

describe("插件来源轮次强制按 Agent Lite 发送", () => {
  beforeEach(resetSendEnv);

  it.each<UiChatMode>(["chat", "complex", "focus", "task", "agent"])(
    "对话档位为 %s 时这一轮仍是 Lite，对话档位不变",
    async (mode) => {
      const { state, request } = await send({ chatMode: mode, pluginOrigin: ORIGIN }, { mode });
      expectLiteRequest(request);
      expect(state.modeByThread).toEqual({ [THREAD]: mode });
    },
  );

  it("有暂存切档时不提交，暂存原样留着", async () => {
    const { state, request } = await send(
      { chatMode: "agent", pluginOrigin: ORIGIN },
      { mode: "agent", staged: true },
    );
    expectLiteRequest(request);
    expect(state.stagedModeByThread).toEqual({
      [THREAD]: { fromMode: "chat", abandonConfirmed: false },
    });
  });

  it("有挂起的模式边界时不消费，边界原样留给用户的下一轮", async () => {
    const { state, request } = await send(
      { chatMode: "complex", pluginOrigin: ORIGIN },
      { mode: "complex", boundary: true },
    );
    expectLiteRequest(request);
    expect(request.usage_segment_id).toBeUndefined();
    expect(state.pendingModeBoundaryByThread).toEqual({ [THREAD]: BOUNDARY });
  });

  it("用户段 metadata 记插件来源与 Lite 档位，正文不加前缀", async () => {
    const { state, request } = await send({ pluginOrigin: ORIGIN }, { mode: "chat" });
    const segment = userSegment(state);
    expect(segment?.content).toBe("插件发来的话");
    expect(request.message).toBe("插件发来的话");
    expect(segment?.metadata?.chatMode).toBe("agent");
    expect(segment?.metadata?.pluginOrigin).toEqual({
      pluginId: "demo.notes",
      runId: "run-1",
      surfaceKind: "page",
    });
  });
});

describe("插件来源轮次不带 sidecar 拒收的字段（契约 §6 补充）", () => {
  beforeEach(resetSendEnv);

  it("unattended：无人值守三项都不带", async () => {
    const { request } = await send({
      pluginOrigin: ORIGIN,
      unattended: true,
      unattendedProfile: "full",
      scheduleRunId: "sched-1",
    });
    expect(request.unattended).toBeUndefined();
    expect(request.unattended_profile).toBeUndefined();
    expect(request.schedule_run_id).toBeUndefined();
    expectLiteRequest(request);
  });

  it("team：办公室团队点名不带", async () => {
    const { request } = await send({ pluginOrigin: ORIGIN, team: { directMemberIds: ["m1"] } });
    expect(request.team).toBeUndefined();
    expectLiteRequest(request);
  });

  it("resume：不按压缩续跑发，照常写用户段", async () => {
    const { state, request } = await send({ pluginOrigin: ORIGIN, resume: true });
    expect(request.resume).toBeFalsy();
    expect(userSegment(state)).toBeDefined();
    expectLiteRequest(request);
  });

  it("harness_resume：不按 Harness 续跑发", async () => {
    const { request } = await send({
      pluginOrigin: ORIGIN,
      harnessResume: {
        schemaVersion: 1,
        planId: "plan-1",
        revision: 2,
        lifecycle: "active",
        resumable: true,
        interrupted: true,
        currentTodoIndex: 0,
      },
    });
    expect(request.harness_resume).toBeFalsy();
    expect(request.harness_plan_id).toBeUndefined();
    expect(request.harness_revision).toBeUndefined();
    expectLiteRequest(request);
  });

  it("compact_only：不按主动压缩发，照常写用户段", async () => {
    const { state, request } = await send({ pluginOrigin: ORIGIN, compactOnly: true });
    expect(request.compact_only).toBeUndefined();
    expect(userSegment(state)).toBeDefined();
    expectLiteRequest(request);
  });

  it("system_origin：不当系统消息发，metadata 也不记系统来源", async () => {
    const { state, request } = await send({
      pluginOrigin: ORIGIN,
      systemOrigin: "subagent_results",
    });
    expect(request.system_origin).toBeUndefined();
    expect(userSegment(state)?.metadata).not.toHaveProperty("systemOrigin");
    expectLiteRequest(request);
  });

  it("plan_context：不带方案上下文，metadata 也不记（插件不能替用户确认方案）", async () => {
    const { state, request } = await send({ pluginOrigin: ORIGIN, planContext: PLAN });
    expect(request.plan_context).toBeUndefined();
    expect(userSegment(state)?.metadata?.planContext).toBeUndefined();
    expectLiteRequest(request);
  });
});

describe("不带 pluginOrigin 时行为不变", () => {
  beforeEach(resetSendEnv);

  it("Complex 档照常 harness=true，并消费挂起的模式边界", async () => {
    const { request } = await send({ chatMode: "complex" }, { mode: "complex", boundary: true });
    expect(request.harness).toBe(true);
    expect(request.mode_boundary).toBe(true);
    expect(request.mode_signature).toBe("agent:complex");
    expect(request).not.toHaveProperty("plugin_origin");
  });

  it("办公室团队点名与无人值守照常下发", async () => {
    const { state, request } = await send({
      team: { directMemberIds: ["m1"] },
      unattended: true,
      unattendedProfile: "full",
      scheduleRunId: "sched-1",
    });
    expect(request.team).toEqual({ direct_member_ids: ["m1"] });
    expect(request.unattended).toBe(true);
    expect(request.schedule_run_id).toBe("sched-1");
    expect(userSegment(state)?.metadata).not.toHaveProperty("pluginOrigin");
  });

  it("方案上下文照常下发为 plan_context，并记进用户段 metadata", async () => {
    const { state, request } = await send({ planContext: PLAN });
    expect(request.plan_context).toEqual(PLAN);
    expect(userSegment(state)?.metadata?.planContext).toEqual(PLAN);
  });

  it("点插件示例卡发出（starterOrigin）：按用户档位发，只在用户段 metadata 记来源", async () => {
    const starterOrigin = { pluginId: "demo.notes", pluginName: "笔记", cardId: "digest" };
    const { state, request } = await send(
      { chatMode: "complex", starterOrigin },
      { mode: "complex" },
    );
    expect(request.harness).toBe(true);
    expect(request.mode_signature).toBe("agent:complex");
    expect(request).not.toHaveProperty("plugin_origin");
    expect(JSON.stringify(request)).not.toContain("digest");
    expect(userSegment(state)?.metadata?.starterOrigin).toEqual(starterOrigin);
    expect(userSegment(state)?.metadata).not.toHaveProperty("pluginOrigin");
  });
});
