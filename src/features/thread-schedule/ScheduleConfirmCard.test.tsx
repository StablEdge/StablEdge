import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 把插值参数拼进键名后面，断言能看到条数、天数等实参。 */
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("../../components/Chat/chatCards/CardTimeoutToggle", () => ({
  CardTimeoutToggle: () => null,
}));

import { approvalKindCard } from "../../components/Chat/chatCards/__fixtures__/approvalKindCard";
import { takeApprovalEdits } from "../chat/approval-edits/approvalEdits";
import { cardRun, scheduleCardInput } from "./__fixtures__/scheduleCardFixtures";
import { ScheduleConfirmCard } from "./ScheduleConfirmCard";
import { scheduleCardOf, type ScheduleCard } from "./scheduleCard";

const APPROVAL = "ap-schedule";
const timing = { remainingSeconds: null, category: "schedule" };
/** 「现在」钉在 2026-11-12 本地中午：第一次运行（11-13）是同一年，第三次（2027）跨年。 */
const NOW = new Date(2026, 10, 12, 12, 0);

function card(over: Record<string, unknown> = {}): ScheduleCard {
  const parsed = scheduleCardOf(scheduleCardInput(over));
  if (!parsed) throw new Error("fixture invalid");
  return parsed;
}

function renderCard(value: ScheduleCard, onDecide = vi.fn()) {
  render(
    <ScheduleConfirmCard card={value} approvalId={APPROVAL} timing={timing} onDecide={onDecide} />,
  );
  return onDecide;
}

/** 打开紧凑下拉，返回菜单。 */
function openSelect(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  return within(screen.getByTestId(`${testId}-menu`));
}

describe("ScheduleConfirmCard", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    takeApprovalEdits(APPROVAL);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("卡头类别词弱化、任务标题做主角；不挂「待确认」标签", () => {
    renderCard(card());
    const header = screen.getByTestId("decision-card-header");
    expect(header.textContent).toContain("thread_schedule.confirm.title");
    expect(within(header).getByText("周报提醒").className).toContain("text-body");
    expect(header.textContent).not.toContain("decision.status.waiting");
  });

  it("重复任务一行写「规则 · 下次 日子」，接下来几次（同年不写年、≥1 年加 X 年后）在悬停里", () => {
    renderCard(card());
    const rule = screen.getByTestId("schedule-confirm-rule");
    expect(rule.textContent).toContain("thread_schedule.rule.weekly");
    expect(rule.textContent).toContain('"days":"周五"');
    // 规则里已有 17:00，下次只写日子。
    expect(screen.getByTestId("schedule-confirm-next-run").textContent).toBe(
      'thread_schedule.confirm.nextBrief{"when":"11月13日"}',
    );
    const tip = rule.getAttribute("aria-description") ?? "";
    const lines = tip.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("thread_schedule.confirm.tip.next");
    expect(lines[0]).toContain('"day":"11月13日","weekday":"周五","time":"17:00"');
    expect(lines[2]).toContain('"day":"2027年11月13日"');
    expect(lines[2]).toContain('thread_schedule.yearsLater{"count":1}');
    expect(lines[3]).toBe("thread_schedule.confirm.tip.timezone Asia/Shanghai");
  });

  it("单次任务一行写「完整时间 · 运行一次」，悬停写时间与距现在", () => {
    const once = { key: "thread_schedule.rule.once", params: { at_ms: String(cardRun().at_ms) } };
    renderCard(card({ recurring: false, next_runs: [cardRun()], rule_summary: once }));
    const when = screen.getByTestId("schedule-confirm-next-run");
    expect(when.textContent).toContain("thread_schedule.when.full");
    expect(when.textContent).not.toContain("2026年");
    expect(screen.getByTestId("schedule-confirm-rule").textContent).toBe(
      'thread_schedule.rule.onceShort{"ns":"tasks"}',
    );
    const tip = when.getAttribute("aria-description") ?? "";
    expect(tip).toContain("thread_schedule.confirm.tip.time");
    expect(tip).toContain("thread_schedule.confirm.tip.fromNow");
  });

  it("高频收成行尾小标签；给了 runs_per_day 写每天约 N 次，频率说明进悬停", () => {
    renderCard(card({ high_frequency: true, runs_per_day: 144 }));
    expect(screen.getByTestId("schedule-confirm-high-frequency").textContent).toBe(
      'thread_schedule.confirm.frequencyShort{"count":144}',
    );
    expect(screen.getByTestId("schedule-confirm-rule").getAttribute("aria-description")).toContain(
      'thread_schedule.confirm.highFrequency{"count":144}',
    );
    renderCard(card({ recurring: false, next_runs: [cardRun()] }));
    expect(screen.getAllByTestId("schedule-confirm-high-frequency")).toHaveLength(1);
  });

  it("硬例外与保持运行收进「部分操作需你回来处理」的悬停说明", () => {
    renderCard(card());
    const hint = screen.getByTestId("schedule-confirm-hint");
    expect(hint.textContent).toBe("thread_schedule.confirm.hardExceptionsHint");
    const lines = (hint.getAttribute("aria-description") ?? "").split("\n");
    expect(lines).toEqual([
      "thread_schedule.confirm.hardExceptions",
      // 11-23 用户定：知识库写入只在只读档被拦，文案是「只读档时写知识库」。
      expect.stringContaining(
        "thread_schedule.hardException.knowledge_write.unless.workspaceWrite",
      ),
      expect.stringContaining("thread_schedule.hardException.memory_write.unless.full"),
      'thread_schedule.confirm.keepRunning{"count":7}',
    ]);
    expect(screen.queryByText("到点时无人值守运行……")).toBeNull();
  });

  it("要做的事默认三行截断，长的给展开 / 收起；短的不给", () => {
    renderCard(card());
    expect(screen.getByTestId("schedule-confirm-prompt").textContent).toBe(
      "整理本周进展\n并发给我",
    );
    expect(screen.queryByTestId("schedule-confirm-prompt-toggle")).toBeNull();

    renderCard(card({ prompt: "一\n二\n三\n四" }));
    const prompts = screen.getAllByTestId("schedule-confirm-prompt");
    expect(prompts[1]).toHaveAttribute("data-clamped", "true");
    const toggle = screen.getByTestId("schedule-confirm-prompt-toggle");
    expect(toggle.textContent).toBe("thread_schedule.confirm.expand");
    fireEvent.click(toggle);
    expect(prompts[1]).not.toHaveAttribute("data-clamped");
    expect(toggle.textContent).toBe("thread_schedule.confirm.collapse");
  });

  it("换权限档与去处记进审批 edits，改回原值就撤掉；建议档标 ✦ 并在菜单里写「建议」", () => {
    const onDecide = renderCard(card());
    expect(screen.getByTestId("schedule-confirm-profile-suggested")).toBeTruthy();
    let profile = openSelect("schedule-confirm-profile");
    expect(profile.getByText("thread_schedule.confirm.suggested")).toBeTruthy();
    expect(profile.getByText("thread_schedule.profile.fullDesc")).toBeTruthy();
    fireEvent.click(profile.getByText("thread_schedule.profile.full"));
    // 换掉建议档后 ✦ 不再标在控件上。
    expect(screen.queryByTestId("schedule-confirm-profile-suggested")).toBeNull();
    const target = openSelect("schedule-confirm-target");
    fireEvent.click(target.getByText("thread_schedule.target.new"));
    fireEvent.click(screen.getByTestId("schedule-confirm-approve"));
    expect(onDecide).toHaveBeenCalledWith(true);
    expect(takeApprovalEdits(APPROVAL)).toEqual({
      permission_profile: "full",
      target: "new_thread",
    });

    profile = openSelect("schedule-confirm-profile");
    fireEvent.click(profile.getByText("thread_schedule.profile.readOnly"));
    profile = openSelect("schedule-confirm-profile");
    fireEvent.click(profile.getByText("thread_schedule.profile.workspaceWrite"));
    expect(takeApprovalEdits(APPROVAL)).toBeUndefined();
  });

  it("不在 editable_fields 里的字段不可改：只显示当前值，不弹菜单", () => {
    renderCard(card({ editable_fields: [] }));
    const profile = screen.getByTestId("schedule-confirm-profile");
    const target = screen.getByTestId("schedule-confirm-target");
    expect(profile).toHaveAttribute("aria-disabled");
    expect(target).toHaveAttribute("aria-disabled");
    expect(target.textContent).toBe("thread_schedule.target.origin");
    fireEvent.click(profile);
    expect(screen.queryByTestId("schedule-confirm-profile-menu")).toBeNull();
  });

  it("审批卡分派：kind=schedule_create 出定时确认卡、按单次放行；版本不对退回通用卡", () => {
    const onApprove = vi.fn();
    const base = { approvalId: APPROVAL, mcp: undefined, timing, onApprove };
    const dispatched = approvalKindCard({
      ...base,
      toolName: "schedule_create",
      kind: "schedule_create",
      toolInput: scheduleCardInput(),
    });
    expect(dispatched).not.toBeNull();
    render(dispatched ?? <div />);
    fireEvent.click(screen.getByTestId("schedule-confirm-approve"));
    expect(onApprove).toHaveBeenCalledWith(true, "once");

    const wrongVersion = scheduleCardInput({ card_version: 2 });
    expect(approvalKindCard({ ...base, kind: "schedule_create", toolInput: wrongVersion })).toBe(
      null,
    );
    const other = {
      ...base,
      toolName: "terminal",
      kind: undefined,
      toolInput: scheduleCardInput(),
    };
    expect(approvalKindCard(other)).toBeNull();
  });
});
