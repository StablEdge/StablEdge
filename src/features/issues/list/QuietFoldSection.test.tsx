/** Q332 外部任务折叠：列表组内子段、看板列底、「要我处理」分组不列折叠的单。 */
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BoardColumnView } from "../board/BoardColumnView";
import { intakeItem, quietIntakeItem } from "../intake/intakeTestFixtures";
import { useIntakeStore } from "../intake/intakeStore";
import { useIssuesStore } from "../issuesStore";
import { quickGroups } from "../quick/quickPanelLogic";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { buildRows, groupRows } from "./groupRows";
import { IssueGroupSection } from "./IssueGroupSection";

const LOUD = intakeItem({ id: "in-1", title: "成员来的请求" });
const QUIET = quietIntakeItem({ id: "in-q", title: "陌生人来的请求" });

function intakeGroup(items = [LOUD, QUIET]) {
  return groupRows(buildRows(items, []), "overview").find((group) => group.key === "intake")!;
}

describe("外部任务折叠（Q332）", () => {
  beforeEach(() => {
    useIssueListCollapsedStore.setState({ collapsed: [] });
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("列表：折叠的单收进「已折叠（外部）」子段，默认收起，点开才显示；组计数不含它", () => {
    const group = intakeGroup();
    render(<IssueGroupSection group={group} activeId={null} now={0} onOpen={() => {}} />);
    expect(group.count).toBe(1);
    expect(screen.getByText("成员来的请求")).toBeTruthy();
    expect(screen.queryByText("陌生人来的请求")).toBeNull();
    const fold = screen.getByTestId("intake-quiet-fold");
    expect(fold.getAttribute("data-expanded")).toBe("false");
    fireEvent.click(fold.querySelector("button")!);
    expect(screen.getByText("陌生人来的请求")).toBeTruthy();
  });

  it("列表：正在看的那一条在折叠段里时自动展开；没有折叠的单不出子段", () => {
    const { rerender } = render(
      <IssueGroupSection group={intakeGroup()} activeId="in-q" now={0} onOpen={() => {}} />,
    );
    expect(screen.getByText("陌生人来的请求")).toBeTruthy();
    rerender(
      <IssueGroupSection group={intakeGroup([LOUD])} activeId={null} now={0} onOpen={() => {}} />,
    );
    expect(screen.queryByTestId("intake-quiet-fold")).toBeNull();
  });

  it("看板：待接入列底部是折叠段，默认收起，列计数不含折叠的", () => {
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
    expect(screen.getByText("成员来的请求")).toBeTruthy();
    expect(screen.queryByText("陌生人来的请求")).toBeNull();
    fireEvent.click(screen.getByTestId("board-quiet-toggle"));
    expect(screen.getByText("陌生人来的请求")).toBeTruthy();
  });

  // 原用例还测标题栏快捷面板里的「另有 N 条已折叠」链接；快捷面板已删（用户 11-15 定），只留分组这一半。
  it("「要我处理」分组：折叠的单不列、不计数", () => {
    expect(quickGroups([LOUD, QUIET], [])[0]?.total).toBe(1);
    expect(quickGroups([QUIET], [])).toEqual([]);
  });
});
