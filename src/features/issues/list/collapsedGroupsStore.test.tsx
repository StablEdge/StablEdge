import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PERSIST_KEY } from "../../../platform/storage";
import { issueRecord } from "../issueTestFixtures";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { groupRows, issueRow } from "./groupRows";
import { IssueGroupSection } from "./IssueGroupSection";

const RUNNING = issueRecord({ id: "run", title: "跑着的任务" });

function doingGroup() {
  return groupRows([issueRow(RUNNING)], "overview").find((group) => group.key === "doing")!;
}

describe("collapsedGroupsStore", () => {
  beforeEach(() => {
    useIssueListCollapsedStore.setState({ collapsed: [] });
  });

  it("组头切换收起 / 展开，并写进持久化的键", () => {
    render(<IssueGroupSection group={doingGroup()} activeId={null} now={0} onOpen={() => {}} />);
    const head = screen.getByRole("button", { expanded: true });
    expect(screen.getByText("跑着的任务")).toBeTruthy();
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("跑着的任务")).toBeNull();
    expect(useIssueListCollapsedStore.getState().collapsed).toEqual(["doing"]);
    expect(useIssueListCollapsedStore.persist.getOptions().name).toBe(
      PERSIST_KEY.ISSUE_LIST_COLLAPSED_V1,
    );
    fireEvent.click(head);
    expect(useIssueListCollapsedStore.getState().collapsed).toEqual([]);
  });

  it("读回时丢掉不认识的组 key", () => {
    const merge = useIssueListCollapsedStore.persist.getOptions().merge!;
    const merged = merge(
      { collapsed: ["doing", "bogus", "intake"] },
      useIssueListCollapsedStore.getState(),
    );
    expect(merged.collapsed).toEqual(["intake", "doing"]);
  });
});
