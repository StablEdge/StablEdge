import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, LOCAL_ERROR_CODE } from "../../entities/errors";
import { createChatErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { currentAccountScopeGeneration } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import type { ChatState } from "../chatState";
import type { ChatGet, ChatSet } from "./actionTypes";
import { settleStaleTurnInterrupt } from "./staleTurnInterrupt";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: () =>
    Promise.resolve({ version: "1.2.3", build_unix: 0, platform: "windows" }),
}));
vi.mock("../modelStore", () => ({
  useModelStore: { getState: () => ({}) },
  resolveThreadModelKey: () => "",
}));

const THREAD = "t1";
const AT_MS = Date.UTC(2026, 9, 23, 8, 0, 0);

function harness(initial: Partial<ChatState> = {}) {
  let state = {
    streamingByThread: {},
    subagentTabs: {},
    errorNoticeByThread: {},
    ...initial,
  } as unknown as ChatState;
  const get = (() => state) as ChatGet;
  const set = ((patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    const next = typeof patch === "function" ? patch(state) : patch;
    state = { ...state, ...next };
  }) as ChatSet;
  return { get, set, state: () => state };
}

describe("settleStaleTurnInterrupt", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
  });

  it("adds an app-exit notice through the factory when the host settles a stale turn", async () => {
    invokeCmd.mockResolvedValue({ assistant_turn_id: "a-9", reason: "app_exit", at_ms: AT_MS });
    const h = harness();
    await settleStaleTurnInterrupt(h.set, h.get, THREAD, currentAccountScopeGeneration());

    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_TURN_INTERRUPT_SETTLE_STALE, {
      threadId: THREAD,
      scopeToken: expect.anything(),
    });
    const notice = h.state().errorNoticeByThread[THREAD];
    expect(notice?.detail.code).toBe(LOCAL_ERROR_CODE.TURN_INTERRUPTED_APP_EXIT);
    expect(notice?.streamId).toBe("a-9");
    expect(notice?.createdAt).toBe(AT_MS);
    expect(notice?.report?.code).toBe(LOCAL_ERROR_CODE.TURN_INTERRUPTED_APP_EXIT);
    expect(notice?.report?.thread).toBe(THREAD);
  });

  it("does nothing when the host has no stale turn", async () => {
    invokeCmd.mockResolvedValue(null);
    const h = harness();
    await settleStaleTurnInterrupt(h.set, h.get, THREAD, currentAccountScopeGeneration());
    expect(h.state().errorNoticeByThread).toEqual({});
  });

  it("skips streaming threads and keeps an existing notice", async () => {
    const existing = createChatErrorNotice({
      threadId: THREAD,
      detail: createDabErrorDetail("OTHER", "x", { retryable: false }),
    });
    for (const initial of [
      { streamingByThread: { [THREAD]: true } },
      { errorNoticeByThread: { [THREAD]: existing } },
    ] as Array<Partial<ChatState>>) {
      const h = harness(initial);
      await settleStaleTurnInterrupt(h.set, h.get, THREAD, currentAccountScopeGeneration());
      expect(invokeCmd).not.toHaveBeenCalled();
    }
  });

  it("swallows host failures", async () => {
    invokeCmd.mockRejectedValue(new Error("offline"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const h = harness();
    await settleStaleTurnInterrupt(h.set, h.get, THREAD, currentAccountScopeGeneration());
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(h.state().errorNoticeByThread).toEqual({});
    warn.mockRestore();
  });
});
