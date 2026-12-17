import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UnreadBadge } from "./UnreadBadge";
import {
  UNREAD_BADGE_DIGITS_CLASS,
  UNREAD_BADGE_MAX,
  UNREAD_BADGE_PLACEMENT,
  UNREAD_BADGE_TONE,
} from "./unreadBadgeConstants";

/** 角标外层（数字包在里面一层，按字形居中）。 */
function badgeOf(text: string): HTMLElement {
  const el = screen.getByText(text).closest<HTMLElement>("[data-unread-badge]");
  if (!el) throw new Error(`badge not found: ${text}`);
  return el;
}

describe("UnreadBadge", () => {
  it("renders nothing for zero or negative counts", () => {
    const { container, rerender } = render(<UnreadBadge count={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UnreadBadge count={-1} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("defaults to the shared 99+ cap and the danger tone", () => {
    expect(UNREAD_BADGE_MAX).toBe(99);
    render(<UnreadBadge count={120} />);
    expect(badgeOf("99+")).toHaveClass(UNREAD_BADGE_TONE.DANGER);
  });

  it("has one fixed shape with white digits for every tone", () => {
    for (const tone of Object.values(UNREAD_BADGE_TONE)) {
      const { unmount } = render(<UnreadBadge count={3} tone={tone} />);
      const badge = badgeOf("3");
      expect(badge).toHaveClass(tone, "h-4", "min-w-4", "text-on-badge", "tabular-nums");
      expect(badge).not.toHaveClass("text-on-accent", "text-on-warning", "text-on-danger");
      unmount();
    }
  });

  it("wraps the digits in their own block so they are centred by glyph, not line box", () => {
    render(<UnreadBadge count={7} />);
    const digits = screen.getByText("7");
    expect(digits.className).toBe(UNREAD_BADGE_DIGITS_CLASS);
    expect(digits.className).toContain("text-box:trim-both_cap_alphabetic");
    expect(digits.parentElement).toBe(badgeOf("7"));
  });

  it("has no placement by default and takes the one passed by the caller", () => {
    const { rerender } = render(<UnreadBadge count={2} />);
    expect(badgeOf("2")).not.toHaveClass("absolute", "ml-auto");
    rerender(<UnreadBadge count={2} placement={UNREAD_BADGE_PLACEMENT.ICON} />);
    expect(badgeOf("2")).toHaveClass("absolute", "left-full", "-top-2");
    rerender(<UnreadBadge count={2} placement={UNREAD_BADGE_PLACEMENT.INLINE} />);
    expect(badgeOf("2")).toHaveClass("ml-auto");
    expect(badgeOf("2")).not.toHaveClass("absolute");
  });

  it("hides the bare number from screen readers when a label is given", () => {
    render(<UnreadBadge count={4} label="4 unread" title="tip" testId="b" />);
    expect(screen.getByText("4")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("4 unread")).toHaveClass("sr-only");
    expect(screen.getByTestId("b")).toHaveAttribute("title", "tip");
  });

  it("respects an explicit max", () => {
    render(<UnreadBadge count={12} max={9} />);
    expect(screen.getByText("9+")).toBeInTheDocument();
  });
});
