import { beforeEach, describe, expect, it, vi } from "vitest";

const snapshotMock = vi.hoisted(() => vi.fn());
vi.mock("../../api/threadAccessScope", () => ({
  getThreadAccessScopeSnapshot: snapshotMock,
  setThreadAccessScope: vi.fn(),
  inheritThreadAccessScope: vi.fn(),
}));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }));

import type { ThreadAccessScopeChangedPayload } from "../../generated/commands";
import { clearAccountScopeToken, resetAccountScopeForTest } from "../../platform/accountScope";
import { useThreadAccessScopeStore } from "../../stores/threadAccessScopeStore";
import { handleChanged, resync } from "./threadAccessScopeSync";

const event = (
  over: Partial<ThreadAccessScopeChangedPayload>,
): ThreadAccessScopeChangedPayload => ({
  revision: 2,
  reason: "set",
  conversation_id: "t1",
  scope: "full",
  ...over,
});

const store = () => useThreadAccessScopeStore.getState();

beforeEach(() => {
  resetAccountScopeForTest();
  snapshotMock
    .mockReset()
    .mockResolvedValue({ revision: 9, entries: [{ conversation_id: "t3", scope: "restricted" }] });
  store().reset();
  useThreadAccessScopeStore.setState({ loaded: true, revision: 1 });
});

describe("threadAccessScopeSync", () => {
  it("连续的事件只更新镜像，不拉 snapshot", () => {
    handleChanged(event({}));
    handleChanged(event({ revision: 3, reason: "thread_deleted", scope: null }));

    expect(store().revision).toBe(3);
    expect(store().entries).toEqual({});
    expect(snapshotMock).not.toHaveBeenCalled();
  });

  it("跳号时重拉 snapshot 对账", async () => {
    handleChanged(event({ revision: 5 }));
    await vi.waitFor(() => expect(snapshotMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(store().revision).toBe(9));
    expect(store().entries).toEqual({ t3: "restricted" });
  });

  it("重拉失败：保留已有镜像，不抛", async () => {
    handleChanged(event({}));
    snapshotMock.mockRejectedValue(new Error("host down"));
    await expect(resync()).resolves.toBeUndefined();
    expect(store().entries).toEqual({ t1: "full" });
  });

  it("换号途中令牌冻结时不拉 snapshot（免得空跑 ACCOUNT_SCOPE_TOKEN_UNAVAILABLE）", async () => {
    clearAccountScopeToken();
    handleChanged(event({ revision: 5 }));
    await resync();
    expect(snapshotMock).not.toHaveBeenCalled();
  });
});
