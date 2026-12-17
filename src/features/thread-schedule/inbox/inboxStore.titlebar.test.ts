/**
 * 收件箱 store 原为标题栏「定时」新增、现供「对话定时」页与消息中心用的部分：暂停 / 恢复、
 * 写操作失败记 `lastError`、第一页之外的未读翻页取齐（有页数上限、在途去重、换号清掉）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleDto, ThreadScheduleRunDto } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  RUN_STATUS,
  SCHEDULE_STATUS,
  UNREAD_RUNS_MAX_PAGES,
  UNREAD_RUNS_PAGE_SIZE,
} from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { fetchUnreadRunsOnce } from "./unreadRuns";

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  cancelSchedule: vi.fn(),
  listRuns: vi.fn(),
  markRunsRead: vi.fn(),
  setSchedulePaused: vi.fn(),
}));
vi.mock("../../../platform/threadSchedule", () => api);

function schedule(id: string, status: string = SCHEDULE_STATUS.ACTIVE): ThreadScheduleDto {
  return { id, status, next_runs: [] } as unknown as ThreadScheduleDto;
}

function run(id: string, patch: Partial<ThreadScheduleRunDto> = {}): ThreadScheduleRunDto {
  return {
    id,
    schedule_id: "s1",
    due_at: 100,
    unread: true,
    status: RUN_STATUS.SUCCEEDED,
    delayed: false,
    exec_thread_id: null,
    source_thread_id: "t1",
    ...patch,
  } as unknown as ThreadScheduleRunDto;
}

function page(items: ThreadScheduleRunDto[], nextBefore: number | null, unreadTotal = 0) {
  return { items, next_before: nextBefore, unread_total: unreadTotal };
}

describe("useScheduleInboxStore（暂停 / 恢复与全部未读）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useScheduleInboxStore.getState().reset();
    api.markRunsRead.mockResolvedValue(0);
    api.setSchedulePaused.mockResolvedValue(undefined);
    api.cancelSchedule.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("暂停：先乐观置为已暂停，调命令后重读；恢复传 false", async () => {
    useScheduleInboxStore.setState({ schedules: [schedule("s1")] });
    let seen: string | undefined;
    api.setSchedulePaused.mockImplementation(async () => {
      seen = useScheduleInboxStore.getState().schedules[0].status;
    });
    api.listSchedules.mockResolvedValue([schedule("s1", SCHEDULE_STATUS.PAUSED)]);

    await useScheduleInboxStore.getState().setPaused("s1", true);
    expect(seen).toBe(SCHEDULE_STATUS.PAUSED);
    expect(api.setSchedulePaused).toHaveBeenCalledWith("s1", true);
    expect(api.listSchedules).toHaveBeenCalledWith(null, true);
    expect(useScheduleInboxStore.getState().lastError).toBeNull();

    api.listSchedules.mockResolvedValue([schedule("s1")]);
    await useScheduleInboxStore.getState().setPaused("s1", false);
    expect(api.setSchedulePaused).toHaveBeenLastCalledWith("s1", false);
  });

  it("暂停失败：记 lastError 并按宿主重读回原状态", async () => {
    useScheduleInboxStore.setState({ schedules: [schedule("s1")] });
    api.setSchedulePaused.mockRejectedValueOnce(new Error("denied"));
    api.listSchedules.mockResolvedValue([schedule("s1")]);

    await useScheduleInboxStore.getState().setPaused("s1", true);

    const state = useScheduleInboxStore.getState();
    expect(state.lastError).toBe("denied");
    expect(state.schedules[0].status).toBe(SCHEDULE_STATUS.ACTIVE);
    useScheduleInboxStore.getState().clearError();
    expect(useScheduleInboxStore.getState().lastError).toBeNull();
  });

  it("取消 / 标已读失败同样记 lastError", async () => {
    useScheduleInboxStore.setState({
      schedules: [schedule("s1")],
      runs: [run("r1")],
      unreadTotal: 1,
    });
    api.cancelSchedule.mockRejectedValueOnce(new Error("c-fail"));
    api.listSchedules.mockResolvedValue([schedule("s1")]);
    await useScheduleInboxStore.getState().cancel("s1");
    expect(useScheduleInboxStore.getState().lastError).toBe("c-fail");

    api.markRunsRead.mockRejectedValueOnce(new Error("m-fail"));
    api.listRuns.mockResolvedValueOnce(page([run("r1")], null, 1));
    await useScheduleInboxStore.getState().markRead(["r1"]);
    expect(useScheduleInboxStore.getState().lastError).toBe("m-fail");
    expect(useScheduleInboxStore.getState().runs[0].unread).toBe(true);
  });

  it("取齐未读：只取未读、每页取宿主上限；与第一页重叠以第一页为准，已读的丢掉", async () => {
    useScheduleInboxStore.setState({
      runs: [run("r1"), run("r2", { unread: false })],
      unreadTotal: 3,
    });
    api.listRuns
      .mockResolvedValueOnce(page([run("r1"), run("r2"), run("r3")], 50))
      .mockResolvedValueOnce(page([run("r4")], null));

    await useScheduleInboxStore.getState().loadUnreadRuns();

    expect(api.listRuns).toHaveBeenNthCalledWith(1, true, UNREAD_RUNS_PAGE_SIZE, null);
    expect(api.listRuns).toHaveBeenNthCalledWith(2, true, UNREAD_RUNS_PAGE_SIZE, 50);
    expect(useScheduleInboxStore.getState().unreadExtra.map((r) => r.id)).toEqual([
      "r1",
      "r3",
      "r4",
    ]);

    // 宿主计数没变就不再翻。
    await useScheduleInboxStore.getState().loadUnreadRuns();
    expect(api.listRuns).toHaveBeenCalledTimes(2);
  });

  it("翻页有上限：超过就停翻并告警，按已取到的算", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    let n = 0;
    api.listRuns.mockImplementation(async () => {
      n += 1;
      return page([run(`p${n}`)], 1000 - n);
    });
    useScheduleInboxStore.setState({ unreadTotal: 999 });

    await useScheduleInboxStore.getState().loadUnreadRuns();

    expect(api.listRuns).toHaveBeenCalledTimes(UNREAD_RUNS_MAX_PAGES);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(useScheduleInboxStore.getState().unreadExtra).toHaveLength(UNREAD_RUNS_MAX_PAGES);
  });

  it("翻页失败：告警并允许下次重试，不抛出", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    api.listRuns.mockRejectedValueOnce(new Error("offline"));
    useScheduleInboxStore.setState({ unreadTotal: 5 });

    await useScheduleInboxStore.getState().loadUnreadRuns();
    expect(warn).toHaveBeenCalled();
    expect(useScheduleInboxStore.getState().unreadFetchedTotal).toBeNull();

    api.listRuns.mockResolvedValueOnce(page([run("ok")], null));
    await useScheduleInboxStore.getState().loadUnreadRuns();
    expect(useScheduleInboxStore.getState().unreadExtra.map((r) => r.id)).toEqual(["ok"]);
  });

  it("在途去重：同时取两次只翻一次；换号 reset 后丢掉在途的那次", async () => {
    let resolve: (value: ReturnType<typeof page>) => void = () => undefined;
    api.listRuns.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const first = fetchUnreadRunsOnce();
    const second = fetchUnreadRunsOnce();
    expect(second).toBe(first);
    expect(api.listRuns).toHaveBeenCalledTimes(1);

    useScheduleInboxStore.getState().reset();
    api.listRuns.mockResolvedValueOnce(page([], null));
    const third = fetchUnreadRunsOnce();
    expect(third).not.toBe(first);
    expect(api.listRuns).toHaveBeenCalledTimes(2);
    resolve(page([], null));
    await Promise.all([first, third]);
    expect(useScheduleInboxStore.getState().unreadExtra).toEqual([]);
  });

  it("宿主事件同样改另取的未读；变成已读的移出", () => {
    useScheduleInboxStore.setState({ unreadExtra: [run("x"), run("y")] });
    useScheduleInboxStore.getState().applyRunChanged({
      run_id: "x",
      schedule_id: "s1",
      source_thread_id: "t1",
      exec_thread_id: "t9",
      status: RUN_STATUS.SUCCEEDED,
      delayed: false,
      unread: false,
    });
    expect(useScheduleInboxStore.getState().unreadExtra.map((r) => r.id)).toEqual(["y"]);
  });

  it("全部已读与 reset 都清掉另取的未读", async () => {
    useScheduleInboxStore.setState({
      unreadExtra: [run("x")],
      unreadFetchedTotal: 1,
      lastError: "e",
    });
    await useScheduleInboxStore.getState().markAllRead();
    expect(useScheduleInboxStore.getState().unreadExtra).toEqual([]);

    useScheduleInboxStore.setState({ unreadExtra: [run("x")] });
    useScheduleInboxStore.getState().reset();
    const state = useScheduleInboxStore.getState();
    expect(state.unreadExtra).toEqual([]);
    expect(state.unreadFetchedTotal).toBeNull();
    expect(state.lastError).toBeNull();
  });
});
