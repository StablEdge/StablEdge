import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleDto } from "../../generated/commands";

const invokeCmd = vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null));
const stopScheduledRun = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => ({ t: 1 }) }));
vi.mock("./runWatcher", () => ({
  stopScheduledRun: (threadId: string) => stopScheduledRun(threadId),
}));

import { CMD } from "../../platform/commands";
import { ScheduleBarSection } from "./ScheduleBarSection";
import { useThreadScheduleStore } from "./threadScheduleStore";
import { useScheduleCenterRequestStore } from "./titlebar/scheduleCenterRequest";

const THREAD = "t1";

function schedule(over: Partial<ThreadScheduleDto> = {}): ThreadScheduleDto {
  return {
    id: "ts_1",
    thread_id: THREAD,
    workspace_id: null,
    title: "日报",
    prompt: "汇总今天的提交",
    rule_kind: "daily",
    rule_expr: "09:00",
    timezone: "Asia/Shanghai",
    target: "new_thread",
    permission_profile: "read-only",
    status: "active",
    next_due_at: Date.now() + 3_600_000,
    jitter_ms: 0,
    run_count: 0,
    last_run_at: null,
    last_run_status: null,
    confirmed_at: 1,
    created_at: 1,
    updated_at: 1,
    next_runs: [],
    rule_summary: { key: "thread_schedule.rule.daily", params: { time: "09:00" } },
    high_frequency: false,
    runs_per_day: null,
    ...over,
  };
}

describe("ScheduleBarSection", () => {
  beforeEach(() => {
    useThreadScheduleStore.getState().reset();
    invokeCmd.mockReset();
    stopScheduledRun.mockReset();
  });

  it("没有定时项也没有在跑的定时轮时不渲染", async () => {
    invokeCmd.mockResolvedValue([]);
    const { container } = render(<ScheduleBarSection threadId={THREAD} />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    expect(invokeCmd.mock.calls[0]).toEqual([
      CMD.THREAD_SCHEDULE_LIST,
      { threadId: THREAD, includeInactive: false },
    ]);
    expect(container).toBeEmptyDOMElement();
  });

  it("展开列出定时项，排队补跑的标延迟执行，× 取消后移除", async () => {
    invokeCmd.mockImplementation(async (cmd: unknown) =>
      cmd === CMD.THREAD_SCHEDULE_LIST ? [schedule()] : null,
    );
    useThreadScheduleStore.getState().setQueued("ts_1", true);
    render(<ScheduleBarSection threadId={THREAD} />);
    await screen.findByTestId("schedule-bar-section");
    fireEvent.click(screen.getByText("thread_schedule.bar.summary"));
    expect(screen.getByText("日报")).toBeTruthy();
    // 行里只留标题 + 短时间；规则、去处、权限在悬停说明里。
    expect(screen.queryByText("thread_schedule.rule.daily")).toBeNull();
    expect(screen.getByTestId("schedule-row-when").textContent).toBe(
      "thread_schedule.when.dayTime",
    );
    const tip = screen.getByTestId("schedule-row-main").getAttribute("aria-description") ?? "";
    expect(tip).toContain("thread_schedule.confirm.rule thread_schedule.rule.daily");
    expect(tip).toContain("thread_schedule.confirm.target thread_schedule.target.new");
    expect(tip).toContain("thread_schedule.confirm.profile thread_schedule.profile.readOnly");
    expect(screen.getByText("thread_schedule.delayed")).toBeTruthy();
    expect(screen.getByLabelText("thread_schedule.target.new")).toBeTruthy();
    fireEvent.click(screen.getByTestId("schedule-cancel"));
    await waitFor(() => expect(screen.queryByTestId("schedule-bar-section")).toBeNull());
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_SCHEDULE_CANCEL, {
      id: "ts_1",
      scopeToken: { t: 1 },
    });
  });

  it("胶囊写件数 + 倒计时（取最近一个，已暂停的不算）；泡泡头只写归属 + 管理入口", async () => {
    invokeCmd.mockImplementation(async (cmd: unknown) =>
      cmd === CMD.THREAD_SCHEDULE_LIST
        ? [
            schedule({ id: "ts_paused", status: "paused", next_due_at: Date.now() + 60_000 }),
            schedule({ id: "ts_2", title: "23:00 夜间渲染", next_due_at: Date.now() + 7_200_000 }),
          ]
        : null,
    );
    render(<ScheduleBarSection threadId={THREAD} />);
    const chip = await screen.findByTestId("schedule-bar-section");
    // 没有插值的假 t 只回键名：暂停的 1 分钟后不算，倒计时取 2 小时后那个。
    expect(chip.textContent).toContain("thread_schedule.relative.hours");
    expect(chip.textContent).not.toContain("thread_schedule.relative.minutes");
    fireEvent.click(screen.getByText("thread_schedule.bar.summary"));
    expect(screen.getByText("thread_schedule.bar.bubbleTitle")).toBeTruthy();
    const whens = screen.getAllByTestId("schedule-row-when").map((el) => el.textContent);
    // 已暂停的不写时间，只挂「已暂停」。
    expect(whens[0]).toBe("");
    expect(screen.getByText("thread_schedule.paused")).toBeTruthy();
    expect(whens[1]).not.toBe("");
    fireEvent.click(screen.getByTestId("schedule-bar-manage"));
    expect(useScheduleCenterRequestStore.getState().pending).toBe(true);
  });

  it("运行中显示无人值守提示与停止按钮，补跑的标延迟执行", async () => {
    invokeCmd.mockResolvedValue([]);
    useThreadScheduleStore.getState().setActiveRun(THREAD, {
      runId: "tsr_1",
      scheduleId: "ts_1",
      title: "日报",
      delayed: true,
      streamId: "s1",
      startedAt: 1,
    });
    render(<ScheduleBarSection threadId={THREAD} />);
    const row = screen.getByTestId("schedule-running-row");
    expect(row.textContent).toContain("dock.chip.schedRun");
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    expect(row.textContent).toContain("thread_schedule.bar.running");
    expect(row.textContent).toContain("thread_schedule.bar.unattendedHint");
    expect(row.textContent).toContain("thread_schedule.delayed");
    fireEvent.click(screen.getByTestId("schedule-running-stop"));
    expect(stopScheduledRun).toHaveBeenCalledWith(THREAD);
  });
});
