import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import tailwindConfig from "../../../tailwind.config";
import {
  CLAMPED_BUBBLE_DEFAULT_BG_CLASS,
  COLLAPSED_FADE_HEIGHT_CLASS,
  COLLAPSED_MAX_HEIGHT_CLASS,
  ClampedUserBubbleContent,
} from "./ClampedUserBubbleContent";
import { CHAT_CHIP_ATTR } from "../../features/chat/chips/chatChipMarker";

const COLLAPSED_SELECTOR = `.${COLLAPSED_MAX_HEIGHT_CLASS}`;

function registered(key: "maxHeight" | "height"): Record<string, string> {
  return (tailwindConfig.theme?.extend?.[key] ?? {}) as Record<string, string>;
}

afterEach(() => vi.restoreAllMocks());

describe("ClampedUserBubbleContent", () => {
  it("uses surface-active fade by default so it matches the normal user bubble", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(
      <ClampedUserBubbleContent onClick={() => undefined}>
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    const fade = container.querySelector(".bg-gradient-to-t");
    expect(fade).toBeTruthy();
    expect(fade?.className).toContain("from-surface-active");
    expect(fade?.className).not.toContain("from-gray-100");
  });

  it("clamps to a whole number of lines and fades exactly the last line", () => {
    // 折叠高度 = 整数 × 行高：改回 em / px 会切在一行中间（旧值 5.6em ≈ 3.45 行）。
    expect(registered("maxHeight")["user-bubble-clamp"]).toMatch(/^\d+lh$/);
    expect(registered("maxHeight")["user-bubble-clamp"]).toBe("4lh");
    expect(COLLAPSED_MAX_HEIGHT_CLASS).toBe("max-h-user-bubble-clamp");
    expect(registered("height")["user-bubble-fade"]).toBe("1lh");
    expect(COLLAPSED_FADE_HEIGHT_CLASS).toBe("h-user-bubble-fade");

    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(
      <ClampedUserBubbleContent onClick={() => undefined}>
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    const content = container.querySelector(COLLAPSED_SELECTOR);
    expect(content).not.toBeNull();
    expect(content?.className).toContain("leading-relaxed");
    const fade = container.querySelector(".bg-gradient-to-t");
    expect(fade?.className).toContain(COLLAPSED_FADE_HEIGHT_CLASS);
    // 渐隐层的 1lh 要和正文同一行高。
    expect(fade?.className).toContain("leading-relaxed");
    expect(fade?.className).not.toMatch(/\d(?:\.\d+)?em\]/);
  });

  it("defaults fade and panel colors to the default bubble background", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(
      <ClampedUserBubbleContent onClick={() => undefined}>
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    const bgToken = CLAMPED_BUBBLE_DEFAULT_BG_CLASS.replace(/^bg-/, "");
    expect(container.querySelector(".bg-gradient-to-t")?.className).toContain(`from-${bgToken}`);
    fireEvent.click(screen.getByTestId("user-bubble-toggle"));
    expect(screen.getByTestId("user-bubble-panel").className).toContain(
      CLAMPED_BUBBLE_DEFAULT_BG_CLASS,
    );
  });

  it("accepts a fade color that matches pinned-plan bubbles", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(
      <ClampedUserBubbleContent onClick={() => undefined} fadeFromClass="from-surface">
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    expect(container.querySelector(".bg-gradient-to-t")?.className).toContain("from-surface");
  });

  it("toggles full content with the corner arrow without triggering the bubble click", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const onClick = vi.fn();
    const { container } = render(
      <ClampedUserBubbleContent onClick={onClick}>
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    const toggle = screen.getByTestId("user-bubble-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByTestId("user-bubble-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(COLLAPSED_SELECTOR)).toBeNull();
    expect(container.querySelector(".bg-gradient-to-t")).toBeNull();
    expect(screen.getByTestId("user-bubble-panel")).toContainElement(
      screen.getByTestId("user-bubble-toggle"),
    );
    fireEvent.click(screen.getByTestId("user-bubble-toggle"));
    expect(container.querySelector(COLLAPSED_SELECTOR)).not.toBeNull();
    expect(screen.queryByTestId("user-bubble-panel")).toBeNull();
  });

  it("collapses the floating panel on outside click and Escape", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    render(
      <ClampedUserBubbleContent onClick={() => undefined}>
        <p>long message</p>
      </ClampedUserBubbleContent>,
    );
    fireEvent.click(screen.getByTestId("user-bubble-toggle"));
    fireEvent.pointerDown(screen.getByTestId("user-bubble-panel"));
    expect(screen.getByTestId("user-bubble-panel")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("user-bubble-panel")).toBeNull();

    fireEvent.click(screen.getByTestId("user-bubble-toggle"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("user-bubble-panel")).toBeNull();
  });

  it("accepts custom content class and collapsed height, and is inert without onClick", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(
      <ClampedUserBubbleContent
        contentClassName="md-body"
        collapsedMaxHeightClass="max-h-user-bubble-md"
      >
        <p>long markdown</p>
      </ClampedUserBubbleContent>,
    );
    const content = container.querySelector(".md-body");
    expect(content?.className).toContain("max-h-user-bubble-md");
    expect(content?.className).not.toContain(COLLAPSED_MAX_HEIGHT_CLASS);
    expect(content?.className).not.toContain("whitespace-pre-wrap");
    expect(content?.className).not.toContain("cursor-pointer");
    fireEvent.click(screen.getByText("long markdown"));
    expect(screen.queryByTestId("user-bubble-panel")).toBeNull();
    fireEvent.click(screen.getByTestId("user-bubble-toggle"));
    expect(screen.getByTestId("user-bubble-panel")).toBeInTheDocument();
  });

  it("ignores clicks coming from a bubble chip even if the chip lets them bubble", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const onClick = vi.fn();
    render(
      <ClampedUserBubbleContent onClick={onClick}>
        <span>plain text</span>
        <span {...{ [CHAT_CHIP_ATTR]: "file" }}>
          <span>chip label</span>
        </span>
      </ClampedUserBubbleContent>,
    );
    fireEvent.click(screen.getByText("chip label"));
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("plain text"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("hides the arrow for short content", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    render(
      <ClampedUserBubbleContent onClick={() => undefined}>
        <p>short</p>
      </ClampedUserBubbleContent>,
    );
    expect(screen.queryByTestId("user-bubble-toggle")).toBeNull();
  });
});
