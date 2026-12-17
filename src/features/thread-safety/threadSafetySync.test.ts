import { beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
const snapshotMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/notification", () => ({
  DESKTOP_NOTIFY_KIND: { ACTION_REQUIRED: "action_required", INFO: "info" },
  sendDesktopNotification: notify,
  threadNotifyTarget: (id: string) => ({ kind: "thread", thread_id: id }),
}));
vi.mock("../../api/threadSafety", () => ({
  getThreadSafetySnapshot: snapshotMock,
  importThreadSafety: vi.fn(),
  setThreadSafety: vi.fn(),
}));
vi.mock("../../i18n", () => ({
  i18n: {
    t: (key: string, options?: Record<string, unknown>) => `${key}|${JSON.stringify(options)}`,
  },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ threads: [{ id: "t1", title: "周报" }] }) },
}));

import type { ThreadSafetyChangedPayload } from "../../generated/commands";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { handleChanged, mobileNotice, resync } from "./threadSafetySync";
import { clearAccountScopeToken, resetAccountScopeForTest } from "../../platform/accountScope";

const event = (over: Partial<ThreadSafetyChangedPayload>): ThreadSafetyChangedPayload => ({
  revision: 2,
  initiator: "mobile",
  reason: "set",
  global_level: "confirm",
  conversation_id: "t1",
  level: "auto_allow",
  source: "mobile",
  expires_at: 1,
  device_id: "d1",
  device_name: "iPhone",
  ...over,
});

beforeEach(() => {
  notify.mockClear();
  resetAccountScopeForTest();
  snapshotMock.mockReset().mockResolvedValue({ revision: 9, global_level: "confirm", entries: [] });
  useThreadSafetyStore.getState().reset();
  useThreadSafetyStore.setState({ loaded: true, revision: 1 });
});

describe("threadSafetySync", () => {
  it("initiator=mobile 时主窗口发一次通知，放宽 / 收紧 / 全局各用各的文案", () => {
    expect(mobileNotice(event({}))?.body).toContain("channel.mobile.safety.notifyBody");
    expect(mobileNotice(event({ level: "confirm", source: "global" }))?.body).toContain(
      "channel.mobile.safety.notifyTighten",
    );
    expect(
      mobileNotice(event({ conversation_id: null, level: null, source: null }))?.body,
    ).toContain("channel.mobile.safety.notifyGlobal");

    handleChanged(event({}), true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][3]).toEqual({ kind: "info", dedupeKey: "thread-safety:2" });
    expect(useThreadSafetyStore.getState().entries.t1?.source).toBe("mobile");
  });

  it("非主窗口只更新镜像不通知；desktop / host 发起的不通知", () => {
    handleChanged(event({}), false);
    handleChanged(event({ revision: 3, initiator: "desktop", source: "desktop" }), true);
    handleChanged(
      event({ revision: 4, initiator: "host", reason: "expired", source: "global" }),
      true,
    );
    expect(notify).not.toHaveBeenCalled();
    expect(useThreadSafetyStore.getState().revision).toBe(4);
  });

  it("跳号时重拉 snapshot 对账", async () => {
    handleChanged(event({ revision: 5 }), false);
    await vi.waitFor(() => expect(snapshotMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(useThreadSafetyStore.getState().revision).toBe(9));
  });

  it("换号途中令牌冻结时不拉 snapshot（免得空跑 ACCOUNT_SCOPE_TOKEN_UNAVAILABLE）", async () => {
    clearAccountScopeToken();
    handleChanged(event({ revision: 5, reason: "imported", conversation_id: null }), false);
    await resync();
    expect(snapshotMock).not.toHaveBeenCalled();
  });
});
