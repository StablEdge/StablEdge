/** 统一列表的表格行：列顺序同常量、「更新时间」列、行内操作浮层的显隐（不改旧测试，另起一份）。 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { issueRecord } from "../issueTestFixtures";
import { issueRow, type IssueListRow } from "./groupRows";
import { IssueListRowItem } from "./IssueListRowItem";
import { ISSUE_TABLE_COLUMN_KEYS } from "./tableColumns";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 5, 10, 30);

function renderRow(row: IssueListRow, active = false, onOpen = vi.fn()) {
  const { container } = render(
    <ul>
      <IssueListRowItem
        row={row}
        active={active}
        now={NOW}
        onOpen={onOpen}
        renderActions={() => (
          <div data-testid="issue-row-actions">
            <button type="button">act</button>
          </div>
        )}
      />
    </ul>,
  );
  const li = container.querySelector("li") as HTMLElement;
  return { li, onOpen };
}

function updatedText(li: HTMLElement): string {
  return li.querySelector("[data-col='updated']")?.textContent ?? "";
}

describe("IssueListRowItem 表格行", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("按列常量的顺序出格：类型紧跟标题，更新时间在截止前", () => {
    const { li } = renderRow(issueRow(issueRecord({ id: "a", title: "订会议室" })));
    const main = li.querySelector("[data-issue-id='a']") as HTMLElement;
    expect(main.tagName).toBe("BUTTON");
    expect(main.children).toHaveLength(ISSUE_TABLE_COLUMN_KEYS.length);
    const cells = Array.from(main.children) as HTMLElement[];
    const titleIndex = ISSUE_TABLE_COLUMN_KEYS.indexOf("title");
    expect(cells[titleIndex]?.textContent).toContain("订会议室");
    expect(cells[titleIndex + 1]?.getAttribute("data-col")).toBe("type");
    const order = cells.map((cell) => cell.getAttribute("data-col")).filter(Boolean);
    expect(order).toEqual(["type", "assignee", "updated", "due"]);
  });

  it("更新时间列显示 updatedAt", () => {
    const record = issueRecord({ createdAt: at(2026, 10, 1, 8), updatedAt: at(2026, 11, 5, 9, 5) });
    expect(updatedText(renderRow(issueRow(record)).li)).toBe("今天 09:05");
  });

  it("没有 updatedAt 时回退显示创建时间", () => {
    const record = issueRecord({ createdAt: at(2026, 11, 4, 8), updatedAt: 0 });
    expect(updatedText(renderRow(issueRow(record)).li)).toBe("昨天");
  });

  it("点行打开详情；点浮层里的操作不打开", () => {
    const { li, onOpen } = renderRow(issueRow(issueRecord({ id: "a" })));
    fireEvent.click(screen.getByRole("button", { name: "act" }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(li.querySelector("[data-issue-id='a']") as HTMLElement);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("浮层平时隐藏，悬停 / 聚焦出现，聚焦进去后钉住", () => {
    const { li } = renderRow(issueRow(issueRecord()));
    const overlay = li.querySelector("[data-trailing='overlay']") as HTMLElement;
    expect(overlay.contains(screen.getByTestId("issue-row-actions"))).toBe(true);
    expect(overlay.className).toContain("group-hover:opacity-100");
    expect(overlay.className).toContain("group-focus-within:opacity-100");
    expect(overlay).toHaveAttribute("data-pinned", "false");
    fireEvent.focus(screen.getByRole("button", { name: "act" }));
    expect(overlay).toHaveAttribute("data-pinned", "true");
  });

  it("选中行：aria-current、选中底色，浮层一直显示", () => {
    const { li } = renderRow(issueRow(issueRecord({ id: "a" })), true);
    expect(li.querySelector("[data-issue-id='a']")).toHaveAttribute("aria-current", "true");
    expect(li.className).toContain("bg-surface-active");
    expect(li.querySelector("[data-trailing='overlay']")).toHaveAttribute("data-pinned", "true");
  });
});
