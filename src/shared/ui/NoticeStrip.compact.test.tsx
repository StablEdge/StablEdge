import { fireEvent, render, screen } from "@testing-library/react";
import { Inbox } from "./icons";
import { describe, expect, it, vi } from "vitest";
import { NoticeStrip, type NoticeCompactSummary } from "./NoticeStrip";

const summary = (over: Partial<NoticeCompactSummary> = {}): NoticeCompactSummary => ({
  icon: Inbox,
  iconClassName: "text-info",
  label: "子代理结果",
  origin: "调研定价",
  title: "基础版 $9/月",
  ...over,
});

describe("NoticeStrip compact（吸顶精简条）", () => {
  it("单行画出「标签 · 来源 · 标题 +N」，与用户气泡同底色、同内边距", () => {
    render(<NoticeStrip testId="bar" compact={summary({ more: "+2" })} />);
    const bar = screen.getByTestId("bar");
    expect(bar).toHaveTextContent("子代理结果");
    expect(screen.getByTestId("notice-compact-origin")).toHaveTextContent("调研定价");
    expect(screen.getByTestId("notice-compact-title")).toHaveTextContent("基础版 $9/月");
    expect(screen.getByTestId("notice-compact-more")).toHaveTextContent("+2");
    expect(bar.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["bg-user-message", "px-5", "py-3", "whitespace-nowrap"]),
    );
    expect(bar.className).not.toContain("backdrop-blur");
  });

  it("没有来源与 +N 时省略这两段", () => {
    render(<NoticeStrip testId="bar" compact={summary({ origin: undefined })} />);
    expect(screen.queryByTestId("notice-compact-origin")).toBeNull();
    expect(screen.queryByTestId("notice-compact-more")).toBeNull();
  });

  it("不传 toggleLabel 时只是展示，不是按钮", () => {
    render(<NoticeStrip testId="bar" compact={summary()} />);
    expect(screen.getByTestId("bar").tagName).toBe("DIV");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("可展开时整条是按钮：带 aria-expanded，点击回调，展开后下沿收直", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <NoticeStrip testId="bar" compact={summary({ toggleLabel: "原文", onToggle })} />,
    );
    const bar = screen.getByRole("button");
    expect(bar).toHaveAttribute("aria-expanded", "false");
    expect(bar).toHaveTextContent("原文");
    expect(bar.className).toContain("rounded-lg");
    fireEvent.click(bar);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <NoticeStrip
        testId="bar"
        compact={summary({ toggleLabel: "原文", onToggle, expanded: true })}
      />,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button").className).toContain("rounded-t-lg");
  });

  it("精简条不当作对话内查找的段落", () => {
    render(<NoticeStrip testId="bar" segmentId="seg-1" compact={summary()} />);
    expect(screen.getByTestId("bar").hasAttribute("data-conversation-find-segment")).toBe(false);
  });
});
