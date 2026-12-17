// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../components/Chat/chatHelpers", () => ({
  fetchSkillList: () => Promise.resolve([{ name: "pdf", description: "整理 PDF", enabled: true }]),
  loadSkillCatalog: () =>
    Promise.resolve([{ name: "pdf", description: "整理 PDF", enabled: true, source: "builtin" }]),
}));

import { SKILL_ATTR } from "../../../components/Chat/chatInput";
import { CHIP_HOVER_OPEN_DELAY_MS } from "./useChipHoverCard";
import { useComposerChipCard } from "./useComposerChipCard";

function Harness() {
  const ref = useRef<HTMLDivElement>(null);
  const card = useComposerChipCard(ref);
  return (
    <>
      <div
        ref={ref}
        data-testid="editable"
        onMouseOver={card.onMouseOver}
        onMouseOut={card.onMouseOut}
        onClick={card.pinFromClick}
      >
        正文
        <span data-testid="chip" {...{ [SKILL_ATTR]: "pdf" }}>
          <span data-testid="chip-label">pdf</span>
        </span>
      </div>
      {card.popover}
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("输入框包裹悬停卡（事件委托）", () => {
  it("指针停在包裹上 300ms 弹出技能卡；停在正文上不弹", () => {
    render(<Harness />);
    fireEvent.mouseOver(screen.getByTestId("editable"));
    act(() => {
      vi.advanceTimersByTime(CHIP_HOVER_OPEN_DELAY_MS);
    });
    expect(screen.queryByTestId("skill-chip-card")).toBeNull();

    fireEvent.mouseOver(screen.getByTestId("chip-label"));
    act(() => {
      vi.advanceTimersByTime(CHIP_HOVER_OPEN_DELAY_MS - 1);
    });
    expect(screen.queryByTestId("skill-chip-card")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("skill-chip-card")).toHaveTextContent("pdf");
  });

  it("包裹内部移动不算离开；单击立即弹出", () => {
    render(<Harness />);
    const chip = screen.getByTestId("chip");
    fireEvent.mouseOut(chip, { relatedTarget: screen.getByTestId("chip-label") });
    fireEvent.click(screen.getByTestId("chip-label"));
    expect(screen.getByTestId("skill-chip-card")).toBeTruthy();
  });
});
