import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleDto, ThreadScheduleRunDto } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { RUN_STATUS, SCHEDULE_STATUS, SCHEDULE_TARGET } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { RunInboxSection } from "./RunInboxSection";
import { ScheduleListSection } from "./ScheduleListSection";

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  cancelSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  listRuns: vi.fn(),
  markRunsRead: vi.fn(),
  setSchedulePaused: vi.fn(),
}));
vi.mock("../../../platform/threadSchedule", () => api);

function schedule(id: string, title: string, status: string): ThreadScheduleDto {
  return {
    id,
    thread_id: "t1",
    title,
    status,
    target: SCHEDULE_TARGET.ORIGIN_THREAD,
    rule_summary: { key: "thread_schedule.rule.daily", params: { time: "09:00" } },
    next_due_at: null,
    last_run_at: null,
    run_count: 0,
    next_runs: [],
  } as unknown as ThreadScheduleDto;
}

function run(id: string, title: string, unread: boolean): ThreadScheduleRunDto {
  return {
    id,
    schedule_id: "s1",
    title_snapshot: title,
    status: RUN_STATUS.SUCCEEDED,
    delayed: false,
    unread,
    due_at: Date.now(),
    attention_reason: [],
    error_code: null,
    summary: null,
    exec_thread_id: "t1",
    source_thread_id: "t1",
  } as unknown as ThreadScheduleRunDto;
}

describe("对话定时两个子页", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    vi.clearAllMocks();
    useScheduleInboxStore.getState().reset();
    api.listRuns.mockResolvedValue({ items: [], next_before: null, unread_total: 0 });
  });

  it("定时列表按状态分组，已取消默认收起；搜索只留匹配的行", () => {
    useScheduleInboxStore.setState({
      schedulesLoaded: true,
      schedules: [
        schedule("s1", "每日早报", SCHEDULE_STATUS.ACTIVE),
        schedule("s2", "周报汇总", SCHEDULE_STATUS.PAUSED),
        schedule("s3", "旧提醒", SCHEDULE_STATUS.CANCELLED),
      ],
    });
    render(<ScheduleListSection tabs={null} />);
    expect(screen.getByText("每日早报")).toBeInTheDocument();
    expect(screen.getByText("周报汇总")).toBeInTheDocument();
    expect(screen.queryByText("旧提醒")).toBeNull();
    expect(screen.getByText("不会再运行，可以删除")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开「已取消」" }));
    expect(screen.getByText("旧提醒")).toBeInTheDocument();

    act(() => useScheduleInboxStore.getState().setFilter({ query: "周报" }));
    expect(screen.queryByText("每日早报")).toBeNull();
    expect(screen.getByText("周报汇总")).toBeInTheDocument();
    expect(screen.getByText("共 1 项")).toBeInTheDocument();
    fireEvent.click(screen.getByText("清空"));
    expect(screen.getByText("每日早报")).toBeInTheDocument();
  });

  it("筛选生效时按钮写出个数", () => {
    useScheduleInboxStore.setState({
      schedulesLoaded: true,
      schedules: [schedule("s1", "每日早报", SCHEDULE_STATUS.ACTIVE)],
      filter: { query: "", threadId: "t1", target: "all", status: SCHEDULE_STATUS.ACTIVE },
    });
    render(<ScheduleListSection tabs={null} />);
    expect(screen.getByTestId("thread-schedule-filter-button")).toHaveTextContent("筛选 · 2");
  });

  it("运行记录切到「未读」只看未读，没有未读时给空态", async () => {
    useScheduleInboxStore.setState({
      runsLoaded: true,
      runs: [run("r1", "未读那条", true), run("r2", "已读那条", false)],
      unreadTotal: 1,
    });
    api.listRuns.mockResolvedValue({ items: [], next_before: null, unread_total: 1 });
    render(<RunInboxSection tabs={null} />);
    expect(screen.getByText("今天")).toBeInTheDocument();
    expect(screen.getByText("已读那条")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "未读" }));
    });
    expect(screen.getByText("未读那条")).toBeInTheDocument();
    expect(screen.queryByText("已读那条")).toBeNull();
    expect(api.listRuns).toHaveBeenCalledWith(true, expect.any(Number), null);

    api.markRunsRead.mockResolvedValue(0);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "标为已读" }));
    });
    expect(screen.getByText("没有未读的运行记录")).toBeInTheDocument();
  });
});
