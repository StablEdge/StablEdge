import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { HistoryChips } from "./HistoryChips";
import type { FacetCounts } from "./historyFacets";
import { EMPTY_ISSUE_FILTER } from "./issueFilter";

const COUNTS: FacetCounts = {
  total: 9,
  outcome: { completed: 4, cancelled: 2, dropped: 1 },
  record: { dispatch: 2, declined: 0 },
  due: { overdue: 0, dueToday: 0 },
  peers: [],
};

describe("HistoryChips · 派出未成（待办历史 F3b）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("竖线右边是记录组，和结论共用一个单选", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <HistoryChips view="done" value={EMPTY_ISSUE_FILTER} onChange={onChange} counts={COUNTS} />,
    );
    const records = screen.getByRole("group", { name: "记录" });
    const chip = within(records).getByRole("button", { name: /派出未成/ });
    expect(chip.textContent).toBe("派出未成2");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY_ISSUE_FILTER, outcome: "dispatch" });

    rerender(
      <HistoryChips
        view="done"
        value={{ ...EMPTY_ISSUE_FILTER, outcome: "dispatch" }}
        onChange={onChange}
        counts={COUNTS}
      />,
    );
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    const outcomes = screen.getByRole("group", { name: "结论" });
    const pressed = within(outcomes)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(0);
  });
});
