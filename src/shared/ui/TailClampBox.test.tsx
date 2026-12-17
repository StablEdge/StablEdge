import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TailClampBox } from "./TailClampBox";
import {
  TAIL_CLAMP_COLLAPSED_CLASS,
  TAIL_CLAMP_DEFAULT_LINES,
  TAIL_CLAMP_FADE_CLASS,
  TAIL_CLAMP_LINES_VAR,
} from "./tailClampConstants";

const TEST_ID = "tail-box";
const EXPANDED_CLASS = "max-h-80 overflow-auto";
const CUSTOM_LINES = 6;

describe("TailClampBox", () => {
  it("默认收起：贴底限高，行数写进 CSS 变量", () => {
    render(
      <TailClampBox data-testid={TEST_ID}>
        <span>tail</span>
      </TailClampBox>,
    );
    const box = screen.getByTestId(TEST_ID);
    expect(box).toHaveAttribute("data-state", "tail");
    expect(box.className).toContain(TAIL_CLAMP_COLLAPSED_CLASS);
    expect(box.className).not.toContain(TAIL_CLAMP_FADE_CLASS);
    expect(box.style.getPropertyValue(TAIL_CLAMP_LINES_VAR)).toBe(`${TAIL_CLAMP_DEFAULT_LINES}`);
    expect(screen.getByText("tail")).toBeInTheDocument();
  });

  it("fade 时顶部渐隐，lines 可自定义", () => {
    render(
      <TailClampBox data-testid={TEST_ID} lines={CUSTOM_LINES} fade>
        x
      </TailClampBox>,
    );
    const box = screen.getByTestId(TEST_ID);
    expect(box.className).toContain(TAIL_CLAMP_FADE_CLASS);
    expect(box.style.getPropertyValue(TAIL_CLAMP_LINES_VAR)).toBe(`${CUSTOM_LINES}`);
  });

  it("展开后改用调用方的限高类，不再渐隐、不再贴底裁剪", () => {
    render(
      <TailClampBox data-testid={TEST_ID} expanded expandedClassName={EXPANDED_CLASS} fade>
        x
      </TailClampBox>,
    );
    const box = screen.getByTestId(TEST_ID);
    expect(box).toHaveAttribute("data-state", "full");
    expect(box.className).toContain(EXPANDED_CLASS);
    expect(box.className).not.toContain(TAIL_CLAMP_COLLAPSED_CLASS);
    expect(box.className).not.toContain(TAIL_CLAMP_FADE_CLASS);
    expect(box.style.getPropertyValue(TAIL_CLAMP_LINES_VAR)).toBe("");
  });
});
