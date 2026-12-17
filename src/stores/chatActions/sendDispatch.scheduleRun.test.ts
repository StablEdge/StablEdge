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

import type { SendMessageOptions } from "../../entities/chat/segmentTypes";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../../features/chat/system-turn/constants";
import { SCHEDULE_ERROR_CODE } from "../../features/thread-schedule/constants";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { CommandError } from "../../platform/invoke";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import type { ChatSet } from "./actionTypes";
import { createSendActions } from "./sendActions";

const MODEL = "chat-model";
const THREAD = "t1";
const RUN_ID = "tsr_1";
const OTHER_HOST_CODE = "MODEL_GATE_REJECTED";

const hostError = (code: string) => new CommandError({ code, message: code, retryable: false });

function setup() {
  const state = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] },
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
  return { actions, state };
}

function hostSend(onSend: () => Promise<unknown>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_SEND_MESSAGE) return onSend();
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
    return undefined;
  });
}

const sentRequests = () =>
  invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE)
    .map(([, args]) => (args as { request: Record<string, unknown> }).request);

const scheduledTurn: SendMessageOptions = {
  threadId: THREAD,
  content: "汇总今天的提交",
  modelKey: MODEL,
  systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
  unattended: true,
  unattendedProfile: "workspace-write",
  scheduleRunId: RUN_ID,
};

describe("scheduled turn send request", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
  });

  it("carries schedule_run_id with the unattended fields", async () => {
    hostSend(async () => undefined);
    setup().actions.sendMessage(scheduledTurn);
    await vi.waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()[0]).toMatchObject({
      system_origin: SYSTEM_ORIGIN_SCHEDULED_TASK,
      unattended: true,
      unattended_profile: "workspace-write",
      schedule_run_id: RUN_ID,
    });
  });

  it("leaves schedule_run_id out of an ordinary turn", async () => {
    hostSend(async () => undefined);
    setup().actions.sendMessage({ threadId: THREAD, content: "你好", modelKey: MODEL });
    await vi.waitFor(() => expect(sentRequests()).toHaveLength(1));
    expect(sentRequests()[0].schedule_run_id).toBeUndefined();
  });

  it("hands the host error code to onRejected (run no longer claimed)", async () => {
    hostSend(async () => {
      throw hostError(SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED);
    });
    const onRejected = vi.fn();
    const { actions, state } = setup();
    actions.sendMessage({ ...scheduledTurn, onRejected });
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(onRejected).toHaveBeenCalledWith(undefined, SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED);
    // 静默：不弹通用发送失败条，本轮用户段与空占位一并撤掉。
    expect(state.errorNoticeByThread[THREAD]).toBeUndefined();
    expect(state.segmentsByThread[THREAD]).toEqual([]);
  });

  it("keeps the generic send-failure notice for other host codes", async () => {
    hostSend(async () => {
      throw hostError(OTHER_HOST_CODE);
    });
    const onRejected = vi.fn();
    const { actions, state } = setup();
    actions.sendMessage({ ...scheduledTurn, onRejected });
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(onRejected).toHaveBeenCalledWith(undefined, OTHER_HOST_CODE);
    expect(state.errorNoticeByThread[THREAD]?.detail.code).toBe(OTHER_HOST_CODE);
  });
});
