/**
 * `mentionUsers` 只作前端本地判定：不随 agent 请求下发 `mention_users`，也不写进用户段 metadata。
 * 带 uuid 的 @ 同事走 `mentionColleagues` → 请求体 `mention_colleagues`（同事整体方案接口 §4），同样不写 metadata。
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

import type { ChatSegment } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";

const MODEL = "chat-model";
const THREAD = "t1";
const ALICE_UUID = "6f1c2b9e-0d4a-4c1e-9a77-1b2c3d4e5f60";

function sentRequest(): Record<string, unknown> {
  const sends = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
  expect(sends).toHaveLength(1);
  return (sends[0][1] as { request: Record<string, unknown> }).request;
}

function setup() {
  const state: any = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    threads: [{ id: THREAD, title: "existing", createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  state.sendMessage = actions.sendMessage;
  return { state, actions };
}

describe("mentionUsers stays local", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.AGENT_ACTIVE_STREAMS ? [] : undefined,
    );
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
  });

  it("does not send mention_users nor store mentionUsers, and still fires onUserSegmentSaved", async () => {
    const { state, actions } = setup();
    const onUserSegmentSaved = vi.fn();
    actions.sendMessage({
      threadId: THREAD,
      content: "@alice 看下",
      modelKey: MODEL,
      mentionUsers: ["alice"],
      onUserSegmentSaved,
    });

    await vi.waitFor(() => expect(onUserSegmentSaved).toHaveBeenCalledTimes(1));
    const sends = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(sends[0][1])).not.toContain("mention_users");
    const user = (state.segmentsByThread[THREAD] as ChatSegment[]).find(
      (s) => s.segType === "user",
    );
    expect(user).toBeDefined();
    expect(user?.metadata ?? {}).not.toHaveProperty("mentionUsers");
    expect(sentRequest()).not.toHaveProperty("mention_colleagues");
  });

  it("sends uuid mentions as mention_colleagues without storing them on the segment", async () => {
    const { state, actions } = setup();
    const onUserSegmentSaved = vi.fn();
    actions.sendMessage({
      threadId: THREAD,
      content: "@alice 看下",
      modelKey: MODEL,
      mentionUsers: ["alice"],
      mentionColleagues: [{ userUuid: ALICE_UUID, displayName: "Alice" }],
      onUserSegmentSaved,
    });

    await vi.waitFor(() => expect(onUserSegmentSaved).toHaveBeenCalledTimes(1));
    expect(sentRequest().mention_colleagues).toEqual([
      { user_uuid: ALICE_UUID, display_name: "Alice" },
    ]);
    const user = (state.segmentsByThread[THREAD] as ChatSegment[]).find(
      (s) => s.segType === "user",
    );
    expect(user?.metadata ?? {}).not.toHaveProperty("mentionColleagues");
  });
});
