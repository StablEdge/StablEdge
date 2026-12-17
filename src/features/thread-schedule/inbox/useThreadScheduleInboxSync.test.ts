import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "../../../platform/accountScope";
import { RUN_STATUS, SCHEDULE_CHANGE_REASON } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { resetScheduleNotifications } from "./scheduleNotifications";
import { createInboxSync } from "./useThreadScheduleInboxSync";

const DEBOUNCE_MS = 50;

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(async () => []),
  cancelSchedule: vi.fn(),
  listRuns: vi.fn(),
  markRunsRead: vi.fn(async () => 0),
}));
const notify = vi.hoisted(() => ({
  sendDesktopNotification: vi.fn(async () => undefined),
  sendBackgroundNotification: vi.fn(),
  retractDesktopNotification: vi.fn(async () => undefined),
}));
const actions = vi.hoisted(() => ({ markReadIfDisplayed: vi.fn(() => false) }));

vi.mock("../../../platform/threadSchedule", () => api);
vi.mock("./runActions", () => actions);
vi.mock("../../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/notification")>()),
  ...notify,
}));
vi.mock("../../desktop-notification/macAlertGuide", () => ({ maybeShowMacAlertGuide: vi.fn() }));
vi.mock("../../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return {
    useAuthStore: create(() => ({ isAuthenticated: true, logoutPending: false, scopeRevision: 0 })),
  };
});

function tokenOf(generation: number) {
  return {
    authTenantId: "t",
    principalKey: `p-${generation}`,
    storageTenantKey: "st",
    storageUserKey: `p-${generation}`,
    generation,
  };
}

const RUN = {
  id: "r1",
  schedule_id: "s1",
  due_at: 100,
  status: RUN_STATUS.SUCCEEDED,
  unread: true,
  title_snapshot: "早报",
  summary: "要闻",
  attention_reason: [],
  exec_thread_id: "t-exec",
  source_thread_id: "t-src",
} as unknown as ThreadScheduleRunDto;

function payload(patch: Partial<ThreadScheduleRunChangedPayload> = {}) {
  return {
    run_id: "r1",
    schedule_id: "s1",
    source_thread_id: "t-src",
    exec_thread_id: "t-exec",
    status: RUN_STATUS.SUCCEEDED,
    delayed: false,
    unread: true,
    ...patch,
  };
}

describe("createInboxSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetScheduleNotifications();
    useScheduleInboxStore.getState().reset();
    api.listRuns.mockResolvedValue({ items: [RUN], next_before: null, unread_total: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    resetAccountScopeForTest();
  });

  it("换号前攒下、还没发的通知属于旧账号：刷新照常，但不再通知", async () => {
    installAccountScopeToken(tokenOf(1));
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onRunChanged(payload());

    clearAccountScopeToken();
    installAccountScopeToken(tokenOf(2));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(api.listRuns).toHaveBeenCalledOnce();
    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
    sync.dispose();
  });

  it("退出途中（令牌已冻结）：不刷新、不通知", async () => {
    installAccountScopeToken(tokenOf(1));
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onRunChanged(payload());
    clearAccountScopeToken();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(api.listRuns).not.toHaveBeenCalled();
    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
    sync.dispose();
  });

  it("连发的事件防抖成一次刷新，刷新后按读到的记录通知一次", async () => {
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onRunChanged(payload({ status: RUN_STATUS.RUNNING }));
    sync.onRunChanged(payload());
    sync.onRunChanged(payload());
    sync.onScheduleChanged({ thread_id: "t-src", schedule_id: "s1", reason: "updated" });
    expect(api.listRuns).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(api.listRuns).toHaveBeenCalledOnce();
    expect(api.listSchedules).toHaveBeenCalledOnce();
    expect(notify.sendBackgroundNotification).toHaveBeenCalledOnce();
    expect(notify.sendBackgroundNotification.mock.calls[0][1]).toBe("要闻");
    expect(useScheduleInboxStore.getState().unreadTotal).toBe(1);

    // 同一条 run 再来一次终态事件（如另一窗口重发）：不再通知。
    sync.onRunChanged(payload());
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(api.listRuns).toHaveBeenCalledTimes(2);
    expect(notify.sendBackgroundNotification).toHaveBeenCalledOnce();
    sync.dispose();
  });

  it("已读事件（标已读回声）只刷新、不通知", async () => {
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onRunChanged(payload({ unread: false }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(api.listRuns).toHaveBeenCalledOnce();
    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
    expect(notify.sendDesktopNotification).not.toHaveBeenCalled();
    expect(actions.markReadIfDisplayed).toHaveBeenCalledOnce();
    sync.dispose();
  });

  it("别的窗口删了定时：先从本地抹掉该项和它的运行记录，再防抖重读", async () => {
    useScheduleInboxStore.setState({ runs: [RUN], unreadTotal: 1 });
    api.listRuns.mockResolvedValue({ items: [], next_before: null, unread_total: 0 });
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onScheduleChanged({
      thread_id: "t-src",
      schedule_id: "s1",
      reason: SCHEDULE_CHANGE_REASON.DELETED,
    });
    expect(useScheduleInboxStore.getState().runs).toEqual([]);
    expect(useScheduleInboxStore.getState().unreadTotal).toBe(0);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(api.listRuns).toHaveBeenCalledOnce();
    sync.dispose();
  });

  it("dispose 后挂起的刷新不再执行", async () => {
    const sync = createInboxSync(DEBOUNCE_MS);
    sync.onRunChanged(payload());
    sync.dispose();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(api.listRuns).not.toHaveBeenCalled();
    expect(notify.sendBackgroundNotification).not.toHaveBeenCalled();
  });
});
