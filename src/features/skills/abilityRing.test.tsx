// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ABILITY_RING_FADE_MS, useAbilityRing } from "./abilityRing";

function Probe({ highlighted }: { highlighted?: boolean }) {
  const ring = useAbilityRing(highlighted);
  return (
    <div data-testid="probe" className={ring.className.trim()} style={ring.style}>
      ring
    </div>
  );
}

function probe(): HTMLElement {
  return screen.getByTestId("probe");
}

describe("useAbilityRing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("高亮时挂上光圈并下发淡出时长", () => {
    render(<Probe highlighted />);

    expect(probe().className).toBe("sd-ability-new");
    expect(probe().style.getPropertyValue("--sd-ability-new-fade")).toBe(
      `${ABILITY_RING_FADE_MS}ms`,
    );
  });

  it("高亮撤销后先留一段淡出，到点才真正摘掉", () => {
    const { rerender } = render(<Probe highlighted />);

    rerender(<Probe highlighted={false} />);
    // store 的计时器早于卡片挂载，直接摘 class 就是一下子消失；这里必须还在，且已进入离场态。
    expect(probe().className).toBe("sd-ability-new sd-ability-new-leaving");

    act(() => vi.advanceTimersByTime(ABILITY_RING_FADE_MS - 1));
    expect(probe().className).toBe("sd-ability-new sd-ability-new-leaving");

    act(() => vi.advanceTimersByTime(1));
    expect(probe().className).toBe("");
  });

  it("从未高亮过的卡片不会凭 false 演一次离场", () => {
    render(<Probe />);

    expect(probe().className).toBe("");
    act(() => vi.advanceTimersByTime(ABILITY_RING_FADE_MS));
    expect(probe().className).toBe("");
  });

  it("淡出途中又装了一次：立刻回到常亮，不被上一轮的计时器掐掉", () => {
    const { rerender } = render(<Probe highlighted />);

    rerender(<Probe highlighted={false} />);
    act(() => vi.advanceTimersByTime(ABILITY_RING_FADE_MS / 2));
    rerender(<Probe highlighted />);
    expect(probe().className).toBe("sd-ability-new");

    act(() => vi.advanceTimersByTime(ABILITY_RING_FADE_MS));
    expect(probe().className).toBe("sd-ability-new");
  });
});
