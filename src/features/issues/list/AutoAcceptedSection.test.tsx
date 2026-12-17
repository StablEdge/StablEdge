/**
 * 「已自动接收」子段（待接入组内）：列表默认展开、行上只有「查看任务」，看板列底默认收起；
 * 点开的是宿主建好的那条任务，不会再发接受命令（静默执行的结果只展示、不改）。
 * 纯逻辑见 `autoAcceptedRows.test.ts`。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { BoardColumnView } from "../board/BoardColumnView";
import { useIssuesLayoutStore } from "../board/layoutStore";
import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { useIntakeStore } from "../intake/intakeStore";
import { IssuesPage } from "../IssuesPage";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { autoAcceptedIntake } from "../pending/pendingItemTestFixtures";
import { TODO_QUICK_ACTION_CLASS } from "../quick/constants";
import { AUTO_ACCEPTED_TEST_ID } from "./autoAcceptedConstants";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { buildRows, groupRows, type IssueListGroup, type IssueListRow } from "./groupRows";
import { IssueGroupSection } from "./IssueGroupSection";
import { IssueRowActions } from "./IssueRowActions";

const AUTO_TITLE = "规则接收的单";
const LOUD = intakeItem({ id: "in-1", title: "成员来的请求" });
const AUTO = autoAcceptedIntake({ title: AUTO_TITLE });
const OPEN_TASK = '[data-row-action="openTask"]';

const callsOf = (name: string) => invokeCmd.mock.calls.filter(([cmd]) => cmd === name);

function intakeGroup(pending = [LOUD], autoAccepted = [AUTO]): IssueListGroup {
  const rows = buildRows(pending, [], [], [], autoAccepted);
  return groupRows(rows, "overview").find((group) => group.key === "intake")!;
}

function renderList(group: IssueListGroup, onOpen: (row: IssueListRow) => void = () => {}) {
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

describe("「已自动接收」子段", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(null);
    useIssuesLayoutStore.setState({ layout: "list" });
    useIssueListCollapsedStore.setState({ collapsed: [] });
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("列表：默认展开，行上只有「查看任务」且不是主按钮，点了把这一行交给页面；组件数不含它", () => {
    const onOpen = vi.fn();
    const group = intakeGroup();
    renderList(group, onOpen);
    expect(group.count).toBe(1);
    const section = screen.getByTestId(AUTO_ACCEPTED_TEST_ID.section);
    expect(section.getAttribute("data-expanded")).toBe("true");
    expect(within(section).getByText(AUTO_TITLE)).toBeTruthy();
    expect(section.querySelectorAll("[data-row-action]")).toHaveLength(1);
    const button = section.querySelector<HTMLElement>(OPEN_TASK)!;
    expect(button.className).toBe(TODO_QUICK_ACTION_CLASS);
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: "in-auto", autoAccepted: true }),
    );
  });

  it("列表：只有已自动接收的单时不画空的待接入列表；点小标题可收起", () => {
    renderList(intakeGroup([]));
    expect(screen.queryByTestId("intake-list")).toBeNull();
    expect(screen.getByTestId(AUTO_ACCEPTED_TEST_ID.list)).toBeTruthy();
    const section = screen.getByTestId(AUTO_ACCEPTED_TEST_ID.section);
    fireEvent.click(section.querySelector("button")!);
    expect(section.getAttribute("data-expanded")).toBe("false");
    expect(screen.queryByTestId(AUTO_ACCEPTED_TEST_ID.list)).toBeNull();
  });

  it("列表：没有已自动接收的单时不出子段", () => {
    renderList(intakeGroup([LOUD], []));
    expect(screen.queryByTestId(AUTO_ACCEPTED_TEST_ID.section)).toBeNull();
    expect(screen.getByTestId("intake-list")).toBeTruthy();
  });

  it("看板：待接入列底是「已自动接收」开关，默认收起，点开才显示；列件数不含它", () => {
    const group = intakeGroup();
    const column = {
      key: "intake" as const,
      sections: [{ key: group.key, rows: group.rows }],
      count: group.count,
    };
    render(
      <BoardColumnView
        column={column}
        now={0}
        activeId={null}
        draggingId={null}
        verdict={null}
        over={false}
        narrowable={false}
        onOpen={() => {}}
        onDragStart={() => {}}
        onHover={() => {}}
        onStep={() => {}}
      />,
    );
    expect(column.count).toBe(1);
    expect(screen.getByText("成员来的请求")).toBeTruthy();
    expect(screen.queryByText(AUTO_TITLE)).toBeNull();
    const toggle = screen.getByTestId(AUTO_ACCEPTED_TEST_ID.boardToggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByText(AUTO_TITLE)).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("待办页：点「查看任务」打开宿主建好的那条任务，不发接受命令、不打开待接入详情", async () => {
    const task = issueRecord({ id: "iss-auto", title: "修复登录页白屏" });
    // 保留期按页面的当前时间算，这里用真实时间造一条刚接收的。
    const auto = autoAcceptedIntake({ title: AUTO_TITLE, decidedAt: Date.now() });
    invokeCmd.mockImplementation(
      async (cmd: string, args?: { pendingOnly?: boolean; id?: string }) => {
        if (cmd === CMD.ISSUE_LIST) return [task];
        if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
        if (cmd === CMD.ISSUE_INTAKE_LIST) {
          return intakeListing(args?.pendingOnly ? [LOUD] : [LOUD, auto]);
        }
        if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
        if (cmd === CMD.ISSUE_GET) return { issue: task, links: [], history: [], mandate: null };
        return null;
      },
    );
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: [task], loaded: true },
      true,
    );
    render(<IssuesPage />);
    const section = await screen.findByTestId(AUTO_ACCEPTED_TEST_ID.section);
    fireEvent.click(section.querySelector<HTMLElement>(OPEN_TASK)!);
    await screen.findByRole("dialog");
    expect(document.querySelector("[data-detail-kind='issue']")).not.toBeNull();
    expect(document.querySelector("[data-detail-kind='intake']")).toBeNull();
    expect(callsOf(CMD.ISSUE_GET).map(([, args]) => args?.id)).toContain("iss-auto");
    expect(callsOf(CMD.ISSUE_INTAKE_ACCEPT)).toHaveLength(0);
    expect(useIntakeStore.getState().selectedId).toBeNull();
  });
});
