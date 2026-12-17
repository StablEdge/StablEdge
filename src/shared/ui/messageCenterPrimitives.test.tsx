/** MC1 新增的 shared/ui 原语：SplitLayout、ActionButton、InlineBadge、EmptyState。 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActionButton } from "./ActionButton";
import { ACTION_BUTTON_VARIANT, INLINE_BADGE_TONE } from "./actionButtonConstants";
import { EmptyState } from "./EmptyState";
import { InlineBadge } from "./InlineBadge";
import { SplitLayout } from "./SplitLayout";
import { UNREAD_BADGE_MAX } from "./unreadBadgeConstants";

const LIST_WIDTH = 320;

describe("SplitLayout", () => {
  it("renders a fixed-width primary pane and a flexible secondary pane with labels", () => {
    render(
      <SplitLayout
        primaryWidthPx={LIST_WIDTH}
        primaryLabel="list"
        secondaryLabel="detail"
        primary={<span>left</span>}
        secondary={<span>right</span>}
      />,
    );
    const primary = screen.getByRole("region", { name: "list" });
    const secondary = screen.getByRole("region", { name: "detail" });
    expect(primary).toHaveAttribute("data-split-pane", "primary");
    expect(primary.style.width).toBe(`${LIST_WIDTH}px`);
    expect(primary).toHaveTextContent("left");
    expect(secondary).toHaveAttribute("data-split-pane", "secondary");
    expect(secondary.className).toContain("flex-1");
    expect(secondary).toHaveTextContent("right");
  });
});

describe("ActionButton", () => {
  it("is a type=button with the soft variant by default and forwards clicks", () => {
    const onClick = vi.fn();
    render(<ActionButton onClick={onClick}>go</ActionButton>);
    const button = screen.getByRole("button", { name: "go" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("data-variant", ACTION_BUTTON_VARIANT.SOFT);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("applies the requested variant and never uses a border class", () => {
    for (const variant of Object.values(ACTION_BUTTON_VARIANT)) {
      const { unmount } = render(<ActionButton variant={variant}>{variant}</ActionButton>);
      const button = screen.getByRole("button", { name: variant });
      expect(button).toHaveAttribute("data-variant", variant);
      expect(button.className).not.toMatch(/(^|\s)border(\s|-)/);
      unmount();
    }
  });
});

describe("InlineBadge", () => {
  it("renders nothing for zero, caps at max and exposes a screen-reader label", () => {
    const { container, rerender } = render(<InlineBadge count={0} />);
    expect(container.firstChild).toBeNull();
    rerender(<InlineBadge count={UNREAD_BADGE_MAX + 1} label="lots" />);
    expect(screen.getByText(`${UNREAD_BADGE_MAX}+`)).toBeInTheDocument();
    expect(screen.getByText("lots")).toHaveClass("sr-only");
    rerender(<InlineBadge count={3} tone={INLINE_BADGE_TONE.MUTED} />);
    expect(screen.getByText("3").parentElement?.className).toContain(INLINE_BADGE_TONE.MUTED);
  });

  it("only has unfilled grey tones (no blue count pills)", () => {
    for (const tone of Object.values(INLINE_BADGE_TONE)) {
      expect(tone).not.toMatch(/(^|\s)bg-/);
      expect(tone).not.toContain("brand");
    }
  });
});

describe("EmptyState", () => {
  it("shows title, description and action, passing data attributes through", () => {
    render(
      <EmptyState
        data-testid="empty"
        title="nothing"
        description="hint"
        action={<button type="button">act</button>}
      />,
    );
    const root = screen.getByTestId("empty");
    expect(root).toHaveTextContent("nothing");
    expect(root).toHaveTextContent("hint");
    expect(screen.getByRole("button", { name: "act" })).toBeInTheDocument();
  });
});
