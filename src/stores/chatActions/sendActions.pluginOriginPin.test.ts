/**
 * 插件指定的模型只管这一轮、不钉成对话的模型（Q459 契约 §3.1）：走完整发送链路
 * （sendActions → sendDispatch）后，看请求里的 `model_key` 和 modelStore 里钉住的模型 / 思考开关。
 * 不带 pluginOrigin 的首发照旧钉本轮显式传入的模型。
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
import type { ChatSegment, SendMessageOptions } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import type { ChatSet } from "./actionTypes";
import { createSendActions } from "./sendActions";

const THREAD = "thread-target";
/** 插件这一轮指定的模型。 */
const PLUGIN_MODEL = "model-x";
/** 用户当前默认模型（「最近使用」）。 */
const USER_MODEL = "model-y";
/** 对话此前已钉住的模型。 */
const PINNED_MODEL = "model-z";
const ORIGIN: PluginOriginRef = {
  pluginId: "demo.notes",
  instanceId: "inst-1",
  runId: "run-1",
  surfaceKind: "page",
};

function setup(): ChatState {
  const state = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] as ChatSegment[] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    modeByThread: {},
    explicitModeByThread: {},
    stagedModeByThread: {},
    pendingModeBoundaryByThread: {},
    modeTransitioningByThread: {},
    threads: [{ id: THREAD, title: "existing", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
    createThread: vi.fn(),
  } as unknown as ChatState;
  const set: ChatSet = (update) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  Object.assign(state, { sendMessage: actions.sendMessage });
  return state;
}

const sentRequest = () => {
  const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
  return (call?.[1] as { request: Record<string, unknown> } | undefined)?.request;
};

async function send(extra: Partial<SendMessageOptions>): Promise<Record<string, unknown>> {
  setup().sendMessage({
    threadId: THREAD,
    content: "帮我整理一下",
    enableThinking: true,
    ...extra,
  });
  await vi.waitFor(() => expect(sentRequest()).toBeDefined());
  return sentRequest() ?? {};
}

function pinned(): { model: string | undefined; thinking: boolean | undefined } {
  const models = useModelStore.getState();
  return { model: models.modelByThread[THREAD], thinking: models.thinkingByThread[THREAD] };
}

describe("首发钉住的模型：插件指定的只管这一轮", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
    useModelStore.setState({
      models: [PLUGIN_MODEL, USER_MODEL, PINNED_MODEL].map((key) => ({
        key,
        label: key,
        displayName: key,
      })),
      selectedModelKey: USER_MODEL,
      enableThinking: false,
      modelByThread: {},
      thinkingByThread: {},
      catalogStatus: "ready",
    });
  });

  it("对话没钉过模型、插件指定 X：钉的是用户默认 Y 和默认思考开关，请求里是 X", async () => {
    const request = await send({ pluginOrigin: ORIGIN, modelKey: PLUGIN_MODEL });
    expect(request.model_key).toBe(PLUGIN_MODEL);
    expect(pinned()).toEqual({ model: USER_MODEL, thinking: false });
  });

  it("对话已钉模型 Z、插件指定 X：钉住的仍是 Z，请求里是 X", async () => {
    useModelStore.setState({
      modelByThread: { [THREAD]: PINNED_MODEL },
      thinkingByThread: { [THREAD]: true },
    });
    const request = await send({ pluginOrigin: ORIGIN, modelKey: PLUGIN_MODEL });
    expect(request.model_key).toBe(PLUGIN_MODEL);
    expect(pinned()).toEqual({ model: PINNED_MODEL, thinking: true });
  });

  it("不带插件来源、显式传 X 的首发：照旧钉 X 和本轮的思考开关", async () => {
    const request = await send({ modelKey: PLUGIN_MODEL });
    expect(request.model_key).toBe(PLUGIN_MODEL);
    expect(pinned()).toEqual({ model: PLUGIN_MODEL, thinking: true });
  });
});
