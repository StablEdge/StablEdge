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

import type { ChatSegment } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import { META_EXPLICIT_CAPABILITIES } from "../../features/chat/capability-mention/ref/constants";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import type { ChatSet } from "./actionTypes";
import { createSendActions } from "./sendActions";

const MODEL = "chat-model";
const THREAD = "t1";
const PLUGIN = "demo.ppt";

function setup() {
  const state = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] as ChatSegment[] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    threads: [{ id: THREAD, title: "existing", createdAt: 1, updatedAt: 1 }],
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

describe("dispatch with composer capability references", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
    usePluginActivationStore.setState({
      catalog: [
        {
          pluginId: PLUGIN,
          pluginName: PLUGIN,
          pluginDisplayName: null,
          i18n: null,
          hasIcon: false,
        },
      ],
      activatedByThread: {},
    });
  });

  it("下发 explicit_capabilities，点名的插件并入 activated_plugin_ids，metadata 记下引用", async () => {
    const { state, actions } = setup();
    const refs = [
      { kind: "plugin", target: PLUGIN },
      { kind: "mcp_server", target: "github" },
      { kind: "plugin", target: PLUGIN },
    ] as const;

    actions.sendMessage({
      threadId: THREAD,
      content: '用 <plugin:["PPT","demo.ppt"]>',
      modelKey: MODEL,
      explicitCapabilities: [...refs],
    });

    await vi.waitFor(() => expect(sentRequest()).toBeDefined());
    const request = sentRequest();
    expect(request?.explicit_capabilities).toEqual([
      { kind: "plugin", target: PLUGIN },
      { kind: "mcp_server", target: "github" },
    ]);
    expect(request?.activated_plugin_ids).toEqual([PLUGIN]);
    expect(request?.explicit_skills).toBeUndefined();
    expect(usePluginActivationStore.getState().activatedByThread[THREAD]).toEqual([PLUGIN]);
    const user = state.segmentsByThread[THREAD].find((s) => s.segType === "user");
    expect(user?.metadata?.[META_EXPLICIT_CAPABILITIES]).toEqual([
      { kind: "plugin", target: PLUGIN },
      { kind: "mcp_server", target: "github" },
    ]);
  });

  it("没有引用时不带字段、metadata 不写键", async () => {
    const { state, actions } = setup();
    actions.sendMessage({ threadId: THREAD, content: "普通消息", modelKey: MODEL });
    await vi.waitFor(() => expect(sentRequest()).toBeDefined());
    expect(sentRequest()?.explicit_capabilities).toBeUndefined();
    const user = state.segmentsByThread[THREAD].find((s) => s.segType === "user");
    expect(user?.metadata).not.toHaveProperty(META_EXPLICIT_CAPABILITIES);
  });
});
