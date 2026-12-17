/**
 * 没有账号登录的形态（Me）：不走登录，isAuthenticated 恒为 false，令牌装好就把待办读一次，
 * 空列表也要落成 loaded（P-027：否则任务页一直转圈）。团队版的换号重读见 `useIssueHostEvents.test.tsx`。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: (...args: unknown[]) => invokeCmd(...args),
}));
// 待接受的派任务会带进 api/auth（一导入就注册界面事件），其余导出保留原样，只替掉事件监听。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
  listenUiEvent: vi.fn(async () => () => undefined),
}));
vi.mock("./issueDeliverer", () => ({ installIssueDeliverer: () => () => undefined }));
vi.mock("./colleague/colleagueSync", () => ({
  syncColleagueTasksOnChange: vi.fn(),
  syncColleagueTaskOnOpen: vi.fn(),
}));
vi.mock("../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/buildFlavor")>();
  return { ...actual, BUILD_CAPS: { ...actual.BUILD_CAPS, ACCOUNT_LOGIN: false } };
});
vi.mock("../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return {
    useAuthStore: create(() => ({
      isAuthenticated: false,
      logoutPending: false,
      scopeRevision: 0,
    })),
  };
});

const { CMD } = await import("../../platform/commands");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../platform/accountScope");
const { useIssuesStore } = await import("./issuesStore");
const { useIssueHostEvents } = await import("./useIssueHostEvents");

const TOKEN = {
  authTenantId: "t",
  principalKey: "p-a",
  storageTenantKey: "st",
  storageUserKey: "p-a",
  generation: 1,
};

async function emptyHost(cmd: string) {
  if (cmd === CMD.ISSUE_LIST) return [];
  if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
  if (cmd === CMD.ISSUE_INTAKE_LIST) return { items: [] };
  if (cmd === CMD.ISSUE_WRITEBACK_ATTENTION) return [];
  if (cmd === CMD.THREAD_QUESTION_PENDING_ALL) return { items: [] };
  return null;
}

describe("useIssueHostEvents 没有账号登录的形态", () => {
  afterEach(() => resetAccountScopeForTest());

  it("isAuthenticated 恒为 false 也读一次，空列表落成 loaded（P-027）", async () => {
    invokeCmd.mockImplementation(emptyHost);
    act(() => installAccountScopeToken(TOKEN));
    renderHook(() => useIssueHostEvents());
    await waitFor(() => expect(useIssuesStore.getState().loaded).toBe(true));
    expect(useIssuesStore.getState()).toMatchObject({ issues: [], loadError: null });
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_LIST)).toBe(true);
  });
});
