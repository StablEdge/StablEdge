import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusTag, type StatusTagTone } from "./StatusTag";
import { STATUS_DOT_BASE_CLASS, STATUS_DOT_TONE_CLASS, STATUS_TEXT_TONE_CLASS } from "./statusDot";

const TONES: StatusTagTone[] = ["run", "wait", "ok", "bad", "off"];

describe("StatusTag", () => {
  it.each(TONES)("%s 档只读 chat-status token，不写死颜色", (tone) => {
    render(<StatusTag tone={tone}>状态</StatusTag>);
    const tag = screen.getByText("状态");
    expect(tag).toHaveAttribute("data-status-tone", tone);
    expect(tag).toHaveClass(`bg-chat-status-${tone}-soft`, `text-chat-status-${tone}`);
    expect(tag).toHaveClass("rounded-chat-tag", "tabular-nums");
    expect(tag.outerHTML).not.toMatch(/#[0-9a-f]{3,6}|border/i);
  });

  it("运行中圆点闪烁，待确认是空心圆点", () => {
    const { container, rerender } = render(<StatusTag tone="run">运行中</StatusTag>);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveClass("animate-pulse");

    rerender(<StatusTag tone="wait">待确认</StatusTag>);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).toHaveClass("ring-current");
    expect(dot).not.toHaveClass("bg-current");
  });

  it("圆点与文字色来自共享的 statusDot 常量，运行态在减少动效下不闪", () => {
    const { container } = render(<StatusTag tone="run">运行中</StatusTag>);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot?.className).toContain(STATUS_DOT_BASE_CLASS);
    expect(dot?.className).toContain(STATUS_DOT_TONE_CLASS.run);
    expect(dot).toHaveClass("reduce-motion:animate-none");
    expect(screen.getByText("运行中")).toHaveClass(STATUS_TEXT_TONE_CLASS.run);
  });

  it("透传 title 作为悬停说明", () => {
    render(
      <StatusTag tone="off" title="复核未通过">
        未验证
      </StatusTag>,
    );
    expect(screen.getByText("未验证")).toHaveAttribute("title", "复核未通过");
  });
});
