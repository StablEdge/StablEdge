import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../i18n";
import { IssueProperties } from "./IssueProperties";
import { issueRecord } from "./issueTestFixtures";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 4, 10, 30);

function dueCell(): HTMLElement {
  const cell = screen.getByTestId("issue-properties").querySelector("[data-due-tone]");
  if (!(cell instanceof HTMLElement)) throw new Error("due cell missing");
  return cell;
}

describe("IssueProperties due", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("shows the full date with the 18:00 clock time and the relative hint", () => {
    render(<IssueProperties issue={issueRecord({ dueAt: at(2026, 11, 5, 18) })} now={NOW} />);
    const text = dueCell().textContent ?? "";
    expect(text).toContain("18:00");
    expect(text).toMatch(/11月5日|Nov 5/);
    expect(text).toMatch(/issues\.due\.rel\.tomorrow|明天/);
  });

  it("shows the type tag, or — when there is none", () => {
    const { unmount } = render(
      <IssueProperties issue={issueRecord({ type: "finance" })} now={NOW} />,
    );
    expect(screen.getByTestId("issue-property-type").textContent).toMatch(
      /财务|issues\.list\.type\.finance/,
    );
    unmount();
    render(<IssueProperties issue={issueRecord({ type: null })} now={NOW} />);
    expect(screen.getByTestId("issue-property-type").textContent).toBe("—");
  });

  it("marks overdue deadlines red with the overdue hint", () => {
    render(<IssueProperties issue={issueRecord({ dueAt: at(2026, 11, 2, 18) })} now={NOW} />);
    const cell = dueCell();
    expect(cell.textContent).toContain("18:00");
    expect(cell.textContent).toMatch(/issues\.due\.rel\.overdue|已逾期/);
    expect(cell.getAttribute("data-due-tone")).toBe("urgent");
  });
});
