/** 已结束页签的分批显示（待办历史 F6）：一次 50 条，点「再显示」接着往下加。纯逻辑见 `endedDays.test.ts`。 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { issueRecord } from "../issueTestFixtures";
import { ENDED_PAGE_SIZE, ENDED_TEST_ID } from "./endedConstants";
import { EndedGroupBody } from "./EndedGroupBody";
import { issueRow, type IssueListRow } from "./groupRows";

const NOW = new Date(2025, 10, 23, 12, 0).getTime();
const EXTRA = 7;
const ROWS = Array.from({ length: ENDED_PAGE_SIZE + EXTRA }, (_, index) =>
  issueRow(issueRecord({ id: `e${index}`, status: "ended", endedAt: NOW, updatedAt: NOW })),
);
const renderRow = (row: IssueListRow) => (
  <li key={row.id} data-row={row.id}>
    {row.id}
  </li>
);
const shownCount = () => document.querySelectorAll("[data-row]").length;

describe("EndedGroupBody", () => {
  it("先画一批，点「再显示」画完后按钮消失", () => {
    render(<EndedGroupBody rows={ROWS} activeId={null} now={NOW} renderRow={renderRow} />);
    expect(shownCount()).toBe(ENDED_PAGE_SIZE);
    expect(screen.getByTestId(ENDED_TEST_ID.band("today"))).toBeTruthy();
    fireEvent.click(screen.getByTestId(ENDED_TEST_ID.more));
    expect(shownCount()).toBe(ENDED_PAGE_SIZE + EXTRA);
    expect(screen.queryByTestId(ENDED_TEST_ID.more)).toBeNull();
  });

  it("不满一批时没有「再显示」", () => {
    render(
      <EndedGroupBody rows={ROWS.slice(0, 3)} activeId={null} now={NOW} renderRow={renderRow} />,
    );
    expect(shownCount()).toBe(3);
    expect(screen.queryByTestId(ENDED_TEST_ID.more)).toBeNull();
  });
});
