/**
 * 被拒绝退回的任务在「待接受」组里的那一行（用户 11-19 定）：和待接入的单列在同一个列表里，行上只有主按钮
 *「处理」，点了把这一行交给页面（页面打开任务详情），不发任何命令。纯逻辑见 `declinedBackRows.test.ts`。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { intakeItem } from "../intake/intakeTestFixtures";
import { useIntakeStore } from "../intake/intakeStore";
import { useIssuesStore } from "../issuesStore";
import { declinedBackIssue } from "../pending/pendingItemTestFixtures";
import { TODO_QUICK_PRIMARY_ACTION_CLASS } from "../quick/constants";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { buildRows, groupRows, type IssueListRow } from "./groupRows";
import { IssueGroupSection } from "./IssueGroupSection";
import { IssueRowActions } from "./IssueRowActions";

const DECLINED = declinedBackIssue();
const PENDING = intakeItem({ id: "in-1", title: "成员来的请求" });
const ROW_ACTION = "[data-row-action]";
const HANDLE = '[data-row-action="handle"]';
const ROW_ACTIONS = '[data-testid="issue-row-actions"]';

function renderIntakeGroup(onOpen: (row: IssueListRow) => void) {
  const rows = buildRows([PENDING], [DECLINED]);
  const group = groupRows(rows, "overview").find((item) => item.key === "intake")!;
  return render(
    <IssueGroupSection
      group={group}
      activeId={null}
      now={0}
      onOpen={onOpen}
      renderActions={(row) => <IssueRowActions row={row} onOpen={onOpen} />}
    />,
  );
}

describe("「待接受」组里被拒绝退回的任务行", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(null);
    useIssueListCollapsedStore.setState({ collapsed: [] });
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("和待接入的单在同一个列表里，组头件数把它算上", () => {
    const { container } = renderIntakeGroup(vi.fn());
    const list = screen.getByTestId("intake-list");
    expect(list.textContent).toContain(PENDING.title);
    expect(list.textContent).toContain(DECLINED.title);
    expect(container.querySelector('[data-group="declined"]')).toBeNull();
    expect(container.querySelector('[data-group="intake"] h4')?.textContent).toContain("2");
  });

  it("行上只有主按钮「处理」，点了把这一行交给页面，不发命令", () => {
    const onOpen = vi.fn();
    renderIntakeGroup(onOpen);
    const list = screen.getByTestId("intake-list");
    expect(list.querySelectorAll(HANDLE)).toHaveLength(1);
    const button = list.querySelector<HTMLElement>(HANDLE)!;
    expect(button.className).toBe(TODO_QUICK_PRIMARY_ACTION_CLASS);
    expect(button.closest(ROW_ACTIONS)!.querySelectorAll(ROW_ACTION)).toHaveLength(1);
    const callsBefore = invokeCmd.mock.calls.length;
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "issue", id: DECLINED.id }),
    );
    expect(invokeCmd.mock.calls).toHaveLength(callsBefore);
  });
});
