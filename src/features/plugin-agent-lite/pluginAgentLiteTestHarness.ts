/**
 * 插件发起 Agent Lite 引擎两组单测（定目标与受理 / 排队与停止）共用的假宿主和工具函数。
 * vi.mock 会被提升到各测试文件顶部，所以 mock 声明留在测试文件里，工厂经动态 import 取这里的 `fake.host`；
 * 本文件不能 import 依赖 `./liteHost` 的模块，否则 mock 工厂会循环加载。
 */
import { expect, vi, type Mock } from "vitest";

import type { SendMessageOptions } from "../../entities/chat/types";
import { PluginAgentLiteError } from "./errors";
import type { RunFrameContext } from "./runFrameObserver";
import { installPluginAgentLiteEventSink } from "./runEvents";
import type { PluginAgentLiteRunEvent, PluginAgentLiteSendRequest } from "./types";

export interface FakeChat {
  threads: { id: string; workspaceUuid?: string | null }[];
  activeThreadId: string | null;
  draftWorkspaceUuid: string | null;
  streamingByThread: Record<string, { turnId: string; streamId: string }>;
  segmentsByThread: Record<string, { turnId: string; segType: string; content: string }[]>;
  modeTransitioningByThread: Record<string, boolean>;
  createThread: Mock;
  sendMessage: Mock;
  stopStreaming: Mock;
  refreshThreadList: Mock;
}

export interface RecordedEvent {
  instanceId: string;
  event: PluginAgentLiteRunEvent;
}

export const THREAD = "thread-existing";
export const ORIGIN = {
  pluginId: "demo.notes",
  instanceId: "inst-1",
  surfaceKind: "workspace",
} as const;
export const OTHER_ORIGIN = {
  pluginId: "demo.other",
  instanceId: "inst-9",
  surfaceKind: "page",
} as const;
export const USER_STREAM = { turnId: "user-turn", streamId: "stream-user" };
/** 假宿主受理的每一轮的 assistant 回合 id。 */
export const TURN = "turn";

const listeners = new Set<(chat: FakeChat) => void>();
const idleWaiters: (() => void)[] = [];
let streamSeq = 0;

export const recordedEvents: RecordedEvent[] = [];

/** 宿主受理：前端登记流、回调落盘。 */
export function accept(options: SendMessageOptions): void {
  const threadId = options.threadId ?? "";
  streamSeq += 1;
  fake.state.chat.streamingByThread[threadId] = { turnId: TURN, streamId: `stream-${streamSeq}` };
  fake.notify();
  options.onUserSegmentSaved?.("seg-user");
}

function createFakeChat(): FakeChat {
  return {
    threads: [{ id: THREAD, workspaceUuid: null }, { id: "thread-active" }],
    activeThreadId: "thread-active",
    draftWorkspaceUuid: "ws-draft",
    streamingByThread: {},
    segmentsByThread: {},
    modeTransitioningByThread: {},
    createThread: vi.fn(() => "thread-created"),
    sendMessage: vi.fn(accept),
    stopStreaming: vi.fn(),
    refreshThreadList: vi.fn(async () => undefined),
  };
}

const state = {
  chat: createFakeChat(),
  projects: new Set<string>(),
  models: new Set<string>(),
  catalogSettled: true,
  generation: 1,
  runSeq: 0,
};

export const fake = {
  state,
  host: {
    chat: () => state.chat,
    subscribeChat: (listener: (chat: FakeChat) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isSubagentThread: (threadId: string) => threadId.startsWith("subagent:"),
    projectExists: async (projectId: string) => state.projects.has(projectId),
    modelCatalogSettled: () => state.catalogSettled,
    awaitModelCatalog: vi.fn(async () => undefined),
    isModelAuthorized: (modelKey: string) => state.models.has(modelKey),
    threadModelKey: () => "default-model",
    threadThinking: (_threadId: string, modelKey: string) => ({ modelKey, enableThinking: true }),
    hostThreadBusy: vi.fn(async () => false),
    hostStreamRunning: vi.fn(async () => false),
    threadIdleMark: () => 0,
    waitForThreadIdle: vi.fn(
      () => new Promise<"idle">((resolve) => idleWaiters.push(() => resolve("idle"))),
    ),
    generation: () => state.generation,
    isCurrentGeneration: (generation: number) => generation === state.generation,
    newRunId: () => `run-${(state.runSeq += 1)}`,
    now: () => 1_000,
  },
  notify: () => {
    for (const listener of [...listeners]) listener(state.chat);
  },
  wakeIdle: () => {
    for (const wake of idleWaiters.splice(0)) wake();
  },
};

/** 复位假宿主与事件记录，并装上记录事件的出口；返回卸载函数。 */
export function resetFakeLiteHost(): () => void {
  listeners.clear();
  idleWaiters.length = 0;
  state.chat = createFakeChat();
  state.projects = new Set(["ws-1"]);
  state.models = new Set(["default-model", "fast-model"]);
  state.catalogSettled = true;
  state.generation = 1;
  state.runSeq = 0;
  fake.host.hostThreadBusy.mockClear();
  fake.host.waitForThreadIdle.mockClear();
  fake.host.awaitModelCatalog.mockClear();
  streamSeq = 0;
  recordedEvents.length = 0;
  return installPluginAgentLiteEventSink((instanceId, event) => {
    recordedEvents.push({ instanceId, event });
  });
}

/** 这一轮跑完：流从前端消失。 */
export function finishStream(threadId: string): void {
  delete fake.state.chat.streamingByThread[threadId];
  fake.notify();
}

/** 流式分发入口的帧上下文：默认取这条对话当前登记的流。 */
export function frameContext(threadId = THREAD, streamId?: string): RunFrameContext {
  return {
    threadId,
    streamId: streamId ?? fake.state.chat.streamingByThread[threadId]?.streamId,
    assistantTurnId: TURN,
    get: () => fake.state.chat,
  };
}

/** 模拟 `handleStreamEnd`：本轮段收尾并把流从前端清掉（同一次 store 变化）。 */
export function settleStream(
  threadId: string,
  segments: { turnId: string; segType: string; content: string }[],
): void {
  fake.state.chat.segmentsByThread[threadId] = segments;
  finishStream(threadId);
}

export function request(
  extra: Partial<PluginAgentLiteSendRequest> = {},
): PluginAgentLiteSendRequest {
  return {
    origin: ORIGIN,
    message: "帮我整理一下",
    thread: { kind: "id", threadId: THREAD },
    ...extra,
  };
}

export function sentOptions(index = 0): SendMessageOptions | undefined {
  const call: unknown[] | undefined = fake.state.chat.sendMessage.mock.calls[index];
  const options: unknown = call?.[0];
  return isSendOptions(options) ? options : undefined;
}

function isSendOptions(value: unknown): value is SendMessageOptions {
  return typeof value === "object" && value !== null && "threadId" in value;
}

export function phases(): string[] {
  return recordedEvents.map(({ event }) => `${event.runId}:${event.phase}`);
}

export async function expectError(
  promise: Promise<unknown>,
  kind: string,
): Promise<PluginAgentLiteError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(PluginAgentLiteError.is(error)).toBe(true);
  if (!PluginAgentLiteError.is(error)) throw new Error("expected PluginAgentLiteError");
  expect(error.kind).toBe(kind);
  return error;
}

export function nextMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
