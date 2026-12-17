import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionButton } from "../ActionButton";
import { ResponsiveToolbar, ToolbarLabel } from "./ResponsiveToolbar";
import { TOOLBAR_COMPACT_ATTR } from "./toolbarConstants";

/** 工具条内容宽（scrollWidth）与可用宽（clientWidth），测试里随时改。 */
const size = { content: 0, available: 0 };
const sizeProps = ["scrollWidth", "clientWidth"] as const;
const originals = sizeProps.map((prop) =>
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop),
);
let resizeCallbacks: Array<() => void> = [];

class ResizeObserverMock {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function Toolbar() {
  return (
    <ResponsiveToolbar data-testid="toolbar">
      <ActionButton icon={<svg aria-hidden="true" />}>复制</ActionButton>
      <button type="button">
        <svg aria-hidden="true" />
        <ToolbarLabel>建任务</ToolbarLabel>
      </button>
    </ResponsiveToolbar>
  );
}

function labelOf(name: string): HTMLElement {
  return screen.getByText(name);
}

beforeEach(() => {
  resizeCallbacks = [];
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get: () => size.content,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => size.available,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  sizeProps.forEach((prop, index) => {
    const original = originals[index];
    if (original) Object.defineProperty(HTMLElement.prototype, prop, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
  });
});

describe("ResponsiveToolbar", () => {
  it("shows every label without wrapping when there is enough width", () => {
    size.content = 300;
    size.available = 400;
    render(<Toolbar />);
    const toolbar = screen.getByTestId("toolbar");
    expect(toolbar).not.toHaveAttribute(TOOLBAR_COMPACT_ATTR);
    expect(toolbar.className).toContain("whitespace-nowrap");
    expect(toolbar.className).toContain("flex-nowrap");
    expect(labelOf("复制").className).toContain("whitespace-nowrap");
    expect(labelOf("建任务").className).toContain("whitespace-nowrap");
    expect(labelOf("复制").className).not.toContain("sr-only");
    expect(screen.getByRole("button", { name: "复制" })).not.toHaveAttribute("title");
  });

  it("collapses to icon-only when the labels do not fit, keeping names and tooltips", () => {
    size.content = 300;
    size.available = 200;
    render(<Toolbar />);
    const toolbar = screen.getByTestId("toolbar");
    expect(toolbar).toHaveAttribute(TOOLBAR_COMPACT_ATTR);
    expect(labelOf("复制").className).toContain("sr-only");
    expect(labelOf("建任务").className).toContain("sr-only");
    // 文字只是视觉上隐藏：读屏名称不变，悬停提示用文字本身。
    const copy = screen.getByRole("button", { name: "复制" });
    expect(copy).toHaveAttribute("title", "复制");
    expect(screen.getByRole("button", { name: "建任务" })).toBeInTheDocument();
  });

  it("expands again once the container is wide enough for the full labels", () => {
    size.content = 300;
    size.available = 200;
    render(<Toolbar />);
    const toolbar = screen.getByTestId("toolbar");
    expect(toolbar).toHaveAttribute(TOOLBAR_COMPACT_ATTR);

    // 还没宽到完整宽度：保持收起。
    size.available = 260;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(toolbar).toHaveAttribute(TOOLBAR_COMPACT_ATTR);

    size.available = 320;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(toolbar).not.toHaveAttribute(TOOLBAR_COMPACT_ATTR);
    expect(labelOf("复制").className).toContain("whitespace-nowrap");
  });
});
