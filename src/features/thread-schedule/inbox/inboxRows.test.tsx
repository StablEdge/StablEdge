import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ThreadScheduleDto, ThreadScheduleRunDto } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { RUN_STATUS, SCHEDULE_STATUS, SCHEDULE_TARGET } from "./constants";
import { RunRow } from "./RunRow";
import { ScheduleRow, type ScheduleRowProps } from "./ScheduleRow";

const SCHEDULE = {
  id: "s1",
  thread_id: "t1",
  title: "每日早报",
  status: SCHEDULE_STATUS.ACTIVE,
  target: SCHEDULE_TARGET.ORIGIN_THREAD,
  rule_summary: { key: "thread_schedule.rule.daily", params: { time: "09:00" } },
  next_due_at: null,
  last_run_at: null,
  run_count: 4,
  next_runs: [],
} as unknown as ThreadScheduleDto;

const RUN = {
  id: "r1",
  title_snapshot: "每日早报",
  status: RUN_STATUS.NEEDS_ATTENTION,
  delayed: true,
  unread: true,
  due_at: Date.UTC(2026, 0, 2, 1, 0),
  attention_reason: ["memory_write"],
  error_code: null,
  summary: null,
  exec_thread_id: "t1",
  source_thread_id: "t1",
} as unknown as ThreadScheduleRunDto;

const button = (name: string) => screen.getByRole("button", { name });
const noButton = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();

function renderSchedule(item: ThreadScheduleDto, handlers: Partial<ScheduleRowProps> = {}) {
  const props: ScheduleRowProps = {
    item,
    threadTitle: "",
    onOpenThread: vi.fn(),
    onSetPaused: vi.fn(),
    onCancel: vi.fn(),
    onDelete: vi.fn(),
    ...handlers,
  };
  return { ...render(<ScheduleRow {...props} />), props };
}

describe("inbox rows", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("定时行按列显示：规则、去处、下次运行、已运行次数、来源对话；点行打开来源对话", () => {
    const onOpenThread = vi.fn();
    renderSchedule(SCHEDULE, { threadTitle: "周报对话", onOpenThread });
    expect(screen.getByText("每天 09:00")).toBeInTheDocument();
    expect(screen.getByText("本对话")).toBeInTheDocument();
    expect(screen.getByText("不会再运行")).toBeInTheDocument();
    expect(screen.getByTitle("已运行 4 次")).toHaveTextContent("4");
    expect(screen.getByTitle("来源对话：周报对话")).toHaveTextContent("周报对话");
    expect(screen.getByTitle("生效中")).toBeInTheDocument();

    fireEvent.click(screen.getByText("每日早报"));
    expect(onOpenThread).toHaveBeenCalledWith("t1");
  });

  it("下次运行列用短写法、完整时间悬停看；单次规则只写「运行一次」；已暂停写在这一列", () => {
    const now = new Date();
    const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 0).getTime();
    const once = {
      ...SCHEDULE,
      rule_summary: { key: "thread_schedule.rule.once", params: { at_ms: String(tonight) } },
      next_due_at: tonight,
    } as ThreadScheduleDto;
    const { rerender, props } = renderSchedule(once);
    expect(screen.getByText("运行一次")).toBeInTheDocument();
    const next = screen.getByText("今天 23:00");
    expect(next.getAttribute("title")).toMatch(/23:00$/);

    rerender(<ScheduleRow {...props} item={{ ...once, status: SCHEDULE_STATUS.PAUSED }} />);
    expect(screen.queryByText("今天 23:00")).toBeNull();
    expect(screen.getAllByText("已暂停").length).toBeGreaterThan(0);
  });

  it("行内操作只有图标，名称在 aria-label / 悬停提示里", () => {
    renderSchedule(SCHEDULE);
    for (const name of ["打开对话", "暂停", "取消定时", "删除"]) {
      const action = button(name);
      expect(action).toHaveAttribute("title", name);
      expect(action).not.toHaveTextContent(name);
    }
  });

  it("取消要两步确认：先点图标，再点红字「确认取消」；移开焦点就作罢", () => {
    const onCancel = vi.fn();
    renderSchedule(SCHEDULE, { onCancel });
    fireEvent.click(button("取消定时"));
    expect(onCancel).not.toHaveBeenCalled();
    const confirm = button("确认取消");
    expect(confirm).toHaveTextContent("确认取消");
    fireEvent.blur(confirm);
    noButton("确认取消");

    fireEvent.click(button("取消定时"));
    fireEvent.click(button("确认取消"));
    expect(onCancel).toHaveBeenCalledWith("s1");
  });

  it("生效中的可暂停，已暂停的可恢复；一步完成，传要切到的状态", () => {
    const onSetPaused = vi.fn();
    const { rerender, props } = renderSchedule(SCHEDULE, { onSetPaused });
    noButton("恢复");
    fireEvent.click(button("暂停"));
    expect(onSetPaused).toHaveBeenLastCalledWith("s1", true);

    rerender(<ScheduleRow {...props} item={{ ...SCHEDULE, status: SCHEDULE_STATUS.PAUSED }} />);
    noButton("暂停");
    fireEvent.click(button("恢复"));
    expect(onSetPaused).toHaveBeenLastCalledWith("s1", false);
    expect(button("取消定时")).toBeInTheDocument();
  });

  it("已取消的定时项不给暂停 / 恢复和取消按钮", () => {
    renderSchedule({ ...SCHEDULE, status: SCHEDULE_STATUS.CANCELLED });
    noButton("取消定时");
    noButton("暂停");
    noButton("恢复");
    expect(screen.getByText("未知对话")).toBeInTheDocument();
  });

  it("任何状态都能删除：先弹确认，确认后才删；生效中的提示会先停止", () => {
    const onDelete = vi.fn();
    const { rerender, props } = renderSchedule(SCHEDULE, { onDelete });
    fireEvent.click(button("删除"));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(/会先停止/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("先不删"));
    expect(onDelete).not.toHaveBeenCalled();

    rerender(<ScheduleRow {...props} item={{ ...SCHEDULE, status: SCHEDULE_STATUS.CANCELLED }} />);
    fireEvent.click(button("删除"));
    expect(screen.queryByText(/会先停止/)).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(onDelete).toHaveBeenCalledWith("s1");
  });

  it("需要处理的未读记录：醒目、状态标签完整、带延迟标签，可在本对话继续与标已读", () => {
    const onContinue = vi.fn();
    const onMarkRead = vi.fn();
    const onOpen = vi.fn();
    const { container } = render(
      <RunRow run={RUN} onOpen={onOpen} onContinue={onContinue} onMarkRead={onMarkRead} />,
    );
    expect(container.querySelector("[data-unread]")).not.toBeNull();
    expect(screen.getByText("需要你处理")).toBeInTheDocument();
    expect(screen.getByText("延迟执行")).toBeInTheDocument();
    expect(screen.getByText("被拦下的步骤：写长期记忆")).toBeInTheDocument();

    fireEvent.click(screen.getByText("在本对话继续"));
    expect(onContinue).toHaveBeenCalledWith(RUN);
    fireEvent.click(button("标为已读"));
    expect(onMarkRead).toHaveBeenCalledWith("r1");
    expect(button("查看")).not.toHaveTextContent("查看");
    fireEvent.click(button("查看"));
    fireEvent.click(screen.getByText("每日早报"));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("操作不盖状态列：状态标签不在操作区里，操作区接在计划时间那一格的位置", () => {
    const { container } = render(
      <RunRow run={RUN} onOpen={vi.fn()} onContinue={vi.fn()} onMarkRead={vi.fn()} />,
    );
    const row = container.querySelector("li");
    const [main, actions] = Array.from(row?.children ?? []);
    expect(within(main as HTMLElement).getByText("需要你处理")).toBeInTheDocument();
    expect(within(actions as HTMLElement).queryByText("需要你处理")).toBeNull();
    expect(within(actions as HTMLElement).getByText("在本对话继续")).toBeInTheDocument();
  });

  it("已读的成功记录：没有继续 / 标已读按钮", () => {
    render(
      <RunRow
        run={{
          ...RUN,
          status: RUN_STATUS.SUCCEEDED,
          unread: false,
          delayed: false,
          attention_reason: [],
        }}
        onOpen={vi.fn()}
        onContinue={vi.fn()}
        onMarkRead={vi.fn()}
      />,
    );
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.queryByText("在本对话继续")).not.toBeInTheDocument();
    noButton("标为已读");
  });
});
