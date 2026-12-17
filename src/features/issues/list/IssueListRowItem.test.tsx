/** 统一列表的截止列：与详情同一种完整写法「X 月 X 日 18:00 · 相对说法」。 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { DUE_DEFAULT_HOUR } from "../assignee/constants";
import { issueRecord } from "../issueTestFixtures";
import { issueRow } from "./groupRows";
import { IssueListRowItem } from "./IssueListRowItem";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 4, 10, 30);

function dueCellOf(dueAt: number | null): HTMLElement {
  const row = issueRow(issueRecord({ id: "due-row", dueAt }));
  const { container } = render(
    <ul>
      <IssueListRowItem row={row} active={false} now={NOW} onOpen={vi.fn()} />
    </ul>,
  );
  const cell = container.querySelector("[data-col='due']");
  if (!(cell instanceof HTMLElement)) throw new Error("due cell missing");
  return cell;
}

describe("IssueListRowItem due column", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("shows month, day, 18:00 and the relative hint", () => {
    const cell = dueCellOf(at(2026, 11, 5, DUE_DEFAULT_HOUR));
    expect(cell.textContent).toBe("11月5日 18:00 · 明天");
    expect(cell.getAttribute("data-due-tone")).toBe("normal");
  });

  it("marks today and overdue as urgent with the full text", () => {
    expect(dueCellOf(at(2026, 11, 4, DUE_DEFAULT_HOUR)).textContent).toBe("11月4日 18:00 · 今天");
    const overdue = dueCellOf(at(2026, 11, 2, DUE_DEFAULT_HOUR));
    expect(overdue.textContent).toBe("11月2日 18:00 · 已逾期 2 天");
    expect(overdue.getAttribute("data-due-tone")).toBe("urgent");
  });

  it("drops the hint beyond a week and shows none when unset", () => {
    expect(dueCellOf(at(2026, 11, 20, DUE_DEFAULT_HOUR)).textContent).toBe("11月20日 18:00");
    expect(dueCellOf(null).textContent).toBe("不设");
  });
});
