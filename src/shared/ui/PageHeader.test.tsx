import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PageFilterChips, PageHeader, PageIconButton, PagePrimaryButton } from "./PageHeader";
import {
  PAGE_CHIPS_CLASS,
  PAGE_FILTER_PANEL_CLASS,
  PAGE_PANEL_CHIP_ACTIVE_CLASS,
  PAGE_PANEL_CHIPS_CLASS,
} from "./pageHeaderStyles";

const TABS = [
  { id: "a", label: "甲" },
  { id: "b", label: "乙" },
] as const;

describe("PageHeader", () => {
  it("renders the title with its description as a hover hint", () => {
    render(<PageHeader title="知识库" description="一句说明" />);
    expect(screen.getByRole("heading", { name: "知识库" })).toHaveAttribute("title", "一句说明");
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("switches sub pages through tabs", () => {
    const onChange = vi.fn();
    render(<PageHeader title="团队" tabs={{ items: TABS, value: "a", onChange }} />);
    expect(screen.getByRole("tab", { name: "甲" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "乙" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("only renders the toolbar row when there is something to show", () => {
    const { container, rerender } = render(<PageHeader title="任务" />);
    expect(container.children).toHaveLength(1);
    rerender(<PageHeader title="任务" toolbar={<span>筛选</span>} />);
    expect(container.children).toHaveLength(2);
    expect(screen.getByText("筛选")).toBeInTheDocument();
  });

  it("puts actions on the right with accessible icon buttons", () => {
    const onSync = vi.fn();
    render(
      <PageHeader
        title="能力"
        badge="示例"
        actions={
          <>
            <PageIconButton label="同步" onClick={onSync}>
              ↻
            </PageIconButton>
            <PagePrimaryButton>安装</PagePrimaryButton>
          </>
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "同步" }));
    expect(onSync).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "安装" })).toHaveAttribute("type", "button");
    expect(screen.getByText("示例")).toBeInTheDocument();
  });
});

describe("PageFilterChips", () => {
  it("marks the selected chip as pressed", () => {
    const onChange = vi.fn();
    render(<PageFilterChips label="筛选" items={TABS} value="b" onChange={onChange} />);
    expect(screen.getByRole("button", { name: "乙" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "甲" }));
    expect(onChange).toHaveBeenCalledWith("a");
  });

  // 11-23 筛选弹层里的选项被挤成竖排：弹层里整块换行，顶栏仍不换行。
  it("panel 变体整块换行、字不折行，选中态用选中色；默认仍是顶栏的不换行横排", () => {
    const { rerender } = render(
      <PageFilterChips label="筛选" items={TABS} value="b" onChange={vi.fn()} variant="panel" />,
    );
    const group = screen.getByRole("group", { name: "筛选" });
    expect(group).toHaveClass(...PAGE_PANEL_CHIPS_CLASS.split(" "));
    expect(group).toHaveClass("flex-wrap");
    const picked = screen.getByRole("button", { name: "乙" });
    expect(picked).toHaveClass("whitespace-nowrap", "shrink-0");
    expect(picked).toHaveClass(...PAGE_PANEL_CHIP_ACTIVE_CLASS.split(" "));
    expect(screen.getByRole("button", { name: "甲" })).not.toHaveClass("bg-chat-selected");

    rerender(<PageFilterChips label="筛选" items={TABS} value="b" onChange={vi.fn()} />);
    const bar = screen.getByRole("group", { name: "筛选" });
    expect(bar).toHaveClass(...PAGE_CHIPS_CLASS.split(" "));
    expect(bar).not.toHaveClass("flex-wrap");
  });

  it("筛选弹层宽度跟内容走，最宽 30rem 且不超过浮层可用宽度，各段有分隔线", () => {
    const classes = PAGE_FILTER_PANEL_CLASS.split(" ");
    expect(classes).toContain("w-max");
    expect(classes).not.toContain("w-80");
    expect(classes).toContain("max-w-[min(30rem,var(--overlay-available-width,calc(100vw-2rem)))]");
    expect(classes).toContain("divide-y");
  });
});
