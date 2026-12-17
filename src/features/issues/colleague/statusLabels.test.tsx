/**
 * v13 状态文案：接收方交回后显示「待对方验收」，派出方仍是「已交回，等验收」；`data-status` 照旧是
 * 显示状态本身（UB 状态或「处理中」），不随文案变。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { ColleagueTaskStatusTag } = await import("./TaskStatusParts");
const { colleagueStatusLabelKey, STATUS_LABEL_KEY } = await import("./statusLabels");
const { COLLEAGUE_ROLE } = await import("./constants");
const { ASSIGNEE_KEY, ASSIGNEE_TEST_ID, COLLEAGUE_IN_PROGRESS, COLLEAGUE_TASK_STATUS } =
  await import("./taskActionConstants");

const SUBMITTED_KEY = `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_TASK_STATUS.submitted}`;
const STARTED = 1_700_000_000_000;

function statusTag() {
  return screen.getByTestId(ASSIGNEE_TEST_ID.status);
}

describe("colleagueStatusLabelKey", () => {
  it("接收方的「已交回」是「待对方验收」，派出方照旧", () => {
    const submitted = COLLEAGUE_TASK_STATUS.submitted;
    expect(colleagueStatusLabelKey(submitted, COLLEAGUE_ROLE.assignee)).toBe(
      STATUS_LABEL_KEY.awaitingPeer,
    );
    expect(colleagueStatusLabelKey(submitted, COLLEAGUE_ROLE.assigner)).toBe(SUBMITTED_KEY);
  });

  it("其余状态两边都按显示状态取", () => {
    for (const role of [COLLEAGUE_ROLE.assignee, COLLEAGUE_ROLE.assigner]) {
      expect(colleagueStatusLabelKey(COLLEAGUE_TASK_STATUS.accepted, role)).toBe(
        `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_TASK_STATUS.accepted}`,
      );
      expect(colleagueStatusLabelKey(COLLEAGUE_IN_PROGRESS, role)).toBe(
        `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_IN_PROGRESS}`,
      );
    }
  });
});

describe("ColleagueTaskStatusTag 的文案", () => {
  it("不传角色按接收方：已交回显示「待对方验收」，data-status 仍是 submitted", () => {
    render(<ColleagueTaskStatusTag status={COLLEAGUE_TASK_STATUS.submitted} />);
    expect(statusTag()).toHaveAttribute("data-status", COLLEAGUE_TASK_STATUS.submitted);
    expect(statusTag().textContent).toBe(STATUS_LABEL_KEY.awaitingPeer);
  });

  it("派出方：已交回仍是「已交回，等验收」", () => {
    render(
      <ColleagueTaskStatusTag
        status={COLLEAGUE_TASK_STATUS.submitted}
        role={COLLEAGUE_ROLE.assigner}
      />,
    );
    expect(statusTag()).toHaveAttribute("data-status", COLLEAGUE_TASK_STATUS.submitted);
    expect(statusTag().textContent).toBe(SUBMITTED_KEY);
  });

  it("接收方开始做之后照旧是「处理中」", () => {
    render(<ColleagueTaskStatusTag status={COLLEAGUE_TASK_STATUS.accepted} startedAt={STARTED} />);
    expect(statusTag()).toHaveAttribute("data-status", COLLEAGUE_IN_PROGRESS);
    expect(statusTag().textContent).toBe(`${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_IN_PROGRESS}`);
  });
});
