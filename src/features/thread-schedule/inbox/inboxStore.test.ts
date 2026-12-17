import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleDto, ThreadScheduleRunDto } from "../../../generated/commands";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "../../../platform/accountScope";
import { RUN_STATUS, RUNS_PAGE_SIZE, SCHEDULE_STATUS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  cancelSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  listRuns: vi.fn(),
  markRunsRead: vi.fn(),
}));
vi.mock("../../../platform/threadSchedule", () => api);

function schedule(id: string, status: string = SCHEDULE_STATUS.ACTIVE): ThreadScheduleDto {
  return { id, status, next_runs: [1, 2] } as unknown as ThreadScheduleDto;
}

function run(id: string, dueAt: number, unread = true, scheduleId = "s1"): ThreadScheduleRunDto {
  return {
    id,
    schedule_id: scheduleId,
    due_at: dueAt,
    unread,
    status: RUN_STATUS.SUCCEEDED,
    delayed: false,
    exec_thread_id: null,
    source_thread_id: "t1",
  } as unknown as ThreadScheduleRunDto;
}

function page(items: ThreadScheduleRunDto[], nextBefore: number | null, unreadTotal: number) {
  return { items, next_before: nextBefore, unread_total: unreadTotal };
}

describe("useScheduleInboxStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useScheduleInboxStore.getState().reset();
    api.markRunsRead.mockResolvedValue(0);
    api.cancelSchedule.mockResolvedValue(undefined);
  });
  afterEach(() => {
    resetAccountScopeForTest();
  });

  it("换号后旧账号晚到的读取结果直接丢弃", async () => {
    const token = (generation: number) => ({
      authTenantId: "t",
      principalKey: `p-${generation}`,
      storageTenantKey: "st",
      storageUserKey: `p-${generation}`,
      generation,
    });
    installAccountScopeToken(token(1));
    let resolveRuns: (value: ReturnType<typeof page>) => void = () => undefined;
    api.listRuns.mockReturnValueOnce(new Promise((resolve) => (resolveRuns = resolve)));
    api.listSchedules.mockResolvedValueOnce([schedule("old")]);

    const pending = useScheduleInboxStore.getState().refresh();
    clearAccountScopeToken();
    installAccountScopeToken(token(2));
    useScheduleInboxStore.getState().reset();
    resolveRuns(page([run("old-run", 100)], null, 7));
    await pending;

    const state = useScheduleInboxStore.getState();
    expect(state.schedules).toEqual([]);
    expect(state.runs).toEqual([]);
    expect(state.unreadTotal).toBe(0);
    expect(state.runsLoaded).toBe(false);
  });

  it("取消：先乐观置为已取消，调命令后重读", async () => {
    useScheduleInboxStore.setState({ schedules: [schedule("s1"), schedule("s2")] });
    let seenDuringCall: string | undefined;
    api.cancelSchedule.mockImplementation(async () => {
      seenDuringCall = useScheduleInboxStore.getState().schedules[0].status;
    });
    api.listSchedules.mockResolvedValue([
      schedule("s1", SCHEDULE_STATUS.CANCELLED),
      schedule("s2"),
    ]);

    await useScheduleInboxStore.getState().cancel("s1");

    expect(seenDuringCall).toBe(SCHEDULE_STATUS.CANCELLED);
    expect(api.cancelSchedule).toHaveBeenCalledWith("s1");
    expect(api.listSchedules).toHaveBeenCalledWith(null, true);
    expect(useScheduleInboxStore.getState().schedules[0].status).toBe(SCHEDULE_STATUS.CANCELLED);
  });

  it("分页：第一页带 next_before，加载更多传 before 并去重；未读数取宿主计数", async () => {
    api.listRuns.mockResolvedValueOnce(page([run("r3", 300), run("r2", 200)], 200, 3));
    await useScheduleInboxStore.getState().loadRuns();
    expect(api.listRuns).toHaveBeenLastCalledWith(false, RUNS_PAGE_SIZE, null);
    expect(useScheduleInboxStore.getState().nextBefore).toBe(200);
    expect(useScheduleInboxStore.getState().unreadTotal).toBe(3);

    api.listRuns.mockResolvedValueOnce(page([run("r2", 200), run("r1", 100)], null, 3));
    await useScheduleInboxStore.getState().loadMoreRuns();
    expect(api.listRuns).toHaveBeenLastCalledWith(false, RUNS_PAGE_SIZE, 200);
    const state = useScheduleInboxStore.getState();
    expect(state.runs.map((r) => r.id)).toEqual(["r3", "r2", "r1"]);
    expect(state.nextBefore).toBeNull();

    // 没有更多时不再请求。
    await useScheduleInboxStore.getState().loadMoreRuns();
    expect(api.listRuns).toHaveBeenCalledTimes(2);
  });

  it("刷新第一页时保留已翻过的更早记录", async () => {
    useScheduleInboxStore.setState({
      runs: [run("r3", 300), run("r2", 200), run("r1", 100)],
      nextBefore: null,
    });
    api.listRuns.mockResolvedValueOnce(page([run("r4", 400), run("r3", 300)], 300, 2));

    await useScheduleInboxStore.getState().loadRuns();

    const state = useScheduleInboxStore.getState();
    expect(state.runs.map((r) => r.id)).toEqual(["r4", "r3", "r2", "r1"]);
    expect(state.nextBefore).toBeNull();
  });

  it("标已读：乐观清未读并减计数，只传给定的 id", async () => {
    useScheduleInboxStore.setState({ runs: [run("r1", 100), run("r2", 200)], unreadTotal: 5 });

    await useScheduleInboxStore.getState().markRead(["r1"]);

    const state = useScheduleInboxStore.getState();
    expect(api.markRunsRead).toHaveBeenCalledWith(["r1"]);
    expect(state.runs.find((r) => r.id === "r1")?.unread).toBe(false);
    expect(state.runs.find((r) => r.id === "r2")?.unread).toBe(true);
    expect(state.unreadTotal).toBe(4);
  });

  it("全部已读：传空数组，本地全清、计数归零", async () => {
    useScheduleInboxStore.setState({ runs: [run("r1", 100), run("r2", 200)], unreadTotal: 9 });

    await useScheduleInboxStore.getState().markAllRead();

    const state = useScheduleInboxStore.getState();
    expect(api.markRunsRead).toHaveBeenCalledWith([]);
    expect(state.runs.every((r) => !r.unread)).toBe(true);
    expect(state.unreadTotal).toBe(0);
  });

  it("标已读失败：记错误并重读", async () => {
    useScheduleInboxStore.setState({ runs: [run("r1", 100)], unreadTotal: 1 });
    api.markRunsRead.mockRejectedValueOnce(new Error("boom"));
    api.listRuns.mockResolvedValueOnce(page([run("r1", 100)], null, 1));

    await useScheduleInboxStore.getState().markRead(["r1"]);

    const state = useScheduleInboxStore.getState();
    expect(state.lastError).toBe("boom");
    expect(state.unreadTotal).toBe(1);
    expect(state.runs[0].unread).toBe(true);
  });

  it("applyRunChanged 就地改状态与未读", () => {
    useScheduleInboxStore.setState({ runs: [run("r1", 100)] });
    useScheduleInboxStore.getState().applyRunChanged({
      run_id: "r1",
      schedule_id: "s1",
      source_thread_id: "t1",
      exec_thread_id: "t9",
      status: RUN_STATUS.FAILED,
      delayed: true,
      unread: false,
    });
    const updated = useScheduleInboxStore.getState().runs[0];
    expect(updated.status).toBe(RUN_STATUS.FAILED);
    expect(updated.delayed).toBe(true);
    expect(updated.unread).toBe(false);
    expect(updated.exec_thread_id).toBe("t9");
  });

  it("删除：乐观去掉该项与它已结束的运行记录（含未读计数），还在跑的留着", async () => {
    const live = { ...run("r4", 400, false, "s1"), status: RUN_STATUS.RUNNING };
    useScheduleInboxStore.setState({
      schedules: [schedule("s1"), schedule("s2")],
      runs: [
        live,
        run("r3", 300, false, "s1"),
        run("r2", 200, true, "s2"),
        run("r1", 100, true, "s1"),
      ],
      unreadTotal: 2,
    });
    api.deleteSchedule.mockResolvedValueOnce(undefined);
    api.listSchedules.mockResolvedValueOnce([schedule("s2")]);
    // 宿主同样留下了还在跑的 r4：重读后它照常在列表里（定时项没了也能显示）。
    api.listRuns.mockResolvedValueOnce(page([live, run("r2", 200, true, "s2")], null, 1));

    const pending = useScheduleInboxStore.getState().remove("s1");
    const optimistic = useScheduleInboxStore.getState();
    expect(optimistic.schedules.map((s) => s.id)).toEqual(["s2"]);
    expect(optimistic.runs.map((r) => r.id)).toEqual(["r4", "r2"]);
    expect(optimistic.unreadTotal).toBe(1);
    await pending;

    expect(api.deleteSchedule).toHaveBeenCalledWith("s1");
    expect(api.listSchedules).toHaveBeenCalledOnce();
    const after = useScheduleInboxStore.getState();
    expect(after.lastError).toBeNull();
    expect(after.schedules.map((s) => s.id)).toEqual(["s2"]);
    expect(after.runs.map((r) => r.id)).toEqual(["r4", "r2"]);
  });

  it("删除失败：记错误，重读后以宿主为准", async () => {
    useScheduleInboxStore.setState({ schedules: [schedule("s1")] });
    api.deleteSchedule.mockRejectedValueOnce(new Error("nope"));
    api.listSchedules.mockResolvedValueOnce([schedule("s1")]);
    api.listRuns.mockResolvedValueOnce(page([], null, 0));

    await useScheduleInboxStore.getState().remove("s1");

    const state = useScheduleInboxStore.getState();
    expect(state.lastError).toBe("nope");
    expect(state.schedules.map((s) => s.id)).toEqual(["s1"]);
  });
});
