// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthState } from "./authStoreTypes";

const fake = vi.hoisted(() => ({
  userUuid: "u-1" as string | null,
  opMe: vi.fn(),
  ensureHostToken: vi.fn(),
}));

vi.mock("../api/auth", () => ({
  authManager: { getUserUuid: () => fake.userUuid, deviceId: "dev-1" },
}));
// 只换 opMe：码表（USER_BACKEND_CODE）经 flavor/teamAuth 在模块顶层就会读到。
vi.mock("../api/auth/userBackend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth/userBackend")>()),
  opMe: fake.opMe,
}));
vi.mock("../api/auth/hostCredentials", () => ({ ensureHostToken: fake.ensureHostToken }));
vi.mock("../api/client", () => ({ apiClient: { baseUrl: "https://ub.test" } }));
vi.mock("../platform/log", () => ({ logger: { warn: vi.fn() } }));

import {
  SELF_NAME_FOCUS_DEBOUNCE_MS,
  SELF_NAME_REFRESH_INTERVAL_MS,
  SELF_NAME_RETRY_DELAYS_MS,
  fillRealNameLater,
  forgetSelfNames,
  installSelfNameFocusRefresh,
} from "./authSelfNames";

function makeStore(realName = "旧名") {
  const state = {
    isAuthenticated: true,
    profile: { realName, nickname: "", avatarUrl: "" },
  } as AuthState;
  const set = vi.fn((partial: Partial<AuthState> | ((s: AuthState) => Partial<AuthState>)) => {
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  });
  return { state, set, get: () => state };
}

beforeEach(() => {
  vi.useFakeTimers();
  forgetSelfNames();
  fake.userUuid = "u-1";
  fake.opMe.mockReset();
  fake.ensureHostToken.mockReset();
  fake.ensureHostToken.mockResolvedValue({ token: "host-token" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("authSelfNames refresh (Q-315)", () => {
  it("补拉 op=me 后以 UB 为准覆盖手里的真名", async () => {
    fake.opMe.mockResolvedValue({ realName: "新名" });
    const { state, set } = makeStore("旧名");
    fillRealNameLater(set, "u-1", "user-token");
    await vi.runAllTimersAsync();
    expect(fake.opMe).toHaveBeenCalledWith({
      baseUrl: "https://ub.test",
      token: "user-token",
      deviceId: "dev-1",
    });
    expect(state.profile.realName).toBe("新名");
  });

  it("回来时已退出或换了账号就丢掉", async () => {
    let resolve: (value: { realName: string }) => void = () => {};
    fake.opMe.mockReturnValue(new Promise((r) => (resolve = r)));
    const { state, set } = makeStore("旧名");
    fillRealNameLater(set, "u-1", "user-token");
    forgetSelfNames();
    resolve({ realName: "新名" });
    await vi.runAllTimersAsync();
    expect(state.profile.realName).toBe("旧名");

    fake.opMe.mockResolvedValue({ realName: "别人" });
    fillRealNameLater(set, "u-1", "user-token");
    fake.userUuid = "u-2";
    await vi.runAllTimersAsync();
    expect(state.profile.realName).toBe("旧名");
  });

  it("失败后按间隔有限次重试，重试改向宿主要 token", async () => {
    fake.opMe.mockRejectedValue(new Error("offline"));
    const { set } = makeStore();
    fillRealNameLater(set, "u-1", "user-token");
    await vi.runAllTimersAsync();
    expect(fake.opMe).toHaveBeenCalledTimes(1 + SELF_NAME_RETRY_DELAYS_MS.length);
    expect(fake.opMe.mock.calls[1]?.[0]).toMatchObject({ token: "host-token" });
    expect(fake.ensureHostToken).toHaveBeenCalledWith({ userFirst: true });
  });

  it("窗口获得焦点：防抖合并，距上次拉取不足 5 分钟不拉", async () => {
    fake.opMe.mockResolvedValue({ realName: "新名" });
    const { state, set, get } = makeStore("旧名");
    const uninstall = installSelfNameFocusRefresh(get, set);
    try {
      fillRealNameLater(set, "u-1", "user-token");
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.opMe).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(SELF_NAME_FOCUS_DEBOUNCE_MS);
      expect(fake.opMe).toHaveBeenCalledTimes(1);

      fake.opMe.mockResolvedValue({ realName: "改过的名" });
      await vi.advanceTimersByTimeAsync(SELF_NAME_REFRESH_INTERVAL_MS);
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(SELF_NAME_FOCUS_DEBOUNCE_MS);
      expect(fake.opMe).toHaveBeenCalledTimes(2);
      expect(fake.opMe.mock.calls[1]?.[0]).toMatchObject({ token: "host-token" });
      expect(state.profile.realName).toBe("改过的名");
    } finally {
      uninstall();
    }
  });

  it("未登录时焦点不触发拉取", async () => {
    const { state, set, get } = makeStore();
    state.isAuthenticated = false;
    const uninstall = installSelfNameFocusRefresh(get, set);
    try {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(SELF_NAME_FOCUS_DEBOUNCE_MS);
      expect(fake.opMe).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });
});
