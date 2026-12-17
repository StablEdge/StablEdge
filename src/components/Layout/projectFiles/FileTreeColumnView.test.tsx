import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PANE_SCROLL_CLASS } from "../../../shared/ui/paneScrollbarMetrics";
import { FileTreeColumnView } from "./FileTreeColumnView";

describe("FileTreeColumnView", () => {
  it("renders toolbar actions, tree and slots", () => {
    const refresh = vi.fn();
    render(
      <FileTreeColumnView
        title="Project"
        titlePath="D:/Project"
        titleTooltip="D:/Project"
        titleIcon={<span>folder</span>}
        actions={[{ id: "refresh", icon: <span>reload</span>, label: "Refresh", onClick: refresh }]}
        loading={false}
        empty={false}
        emptyLabel="Empty"
        tree={<div>Tree content</div>}
        contextMenu={<div>Menu slot</div>}
        modalSlots={<div>Modal slot</div>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refresh).toHaveBeenCalledOnce();
    // 悬停才出现 + 贴分界线的宽滚动条（展开到 --pane-scrollbar-size）。
    expect(screen.getByText("Tree content").parentElement).toHaveClass(
      "sd-hover-scroll",
      PANE_SCROLL_CLASS,
    );
    expect(screen.getByText("Menu slot")).toBeInTheDocument();
    expect(screen.getByText("Modal slot")).toBeInTheDocument();
  });

  it("窄栏把宽度让给项目名，放不下时截断并悬停看全路径（U-14）", () => {
    render(
      <FileTreeColumnView
        title="proj1"
        titleTooltip="/home/tester/ftwork/proj1"
        titleIcon={<span>folder</span>}
        actions={[{ id: "refresh", icon: <span>reload</span>, label: "Refresh", onClick: vi.fn() }]}
        loading={false}
        empty={false}
        emptyLabel="Empty"
        tree={<div>Tree content</div>}
      />,
    );

    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toHaveClass("h-6", "w-6", "@[280px]:h-8", "@[280px]:w-8");
    expect(screen.getByText("folder").parentElement).toHaveClass("hidden", "@[280px]:flex");
    const title = screen.getByText("proj1");
    expect(title).toHaveClass("min-w-0", "truncate");
    expect(title).toHaveAttribute("title", "/home/tester/ftwork/proj1");
  });

  it("窄栏把次要操作收进「更多」菜单，宽栏照常平铺（U-14）", () => {
    const search = vi.fn();
    const openFolder = vi.fn();
    render(
      <FileTreeColumnView
        title="proj1"
        overflowLabel="More actions"
        actions={[
          { id: "search", icon: <span>find</span>, label: "Search", onClick: search },
          {
            id: "open-folder",
            icon: <span>open</span>,
            label: "Open folder",
            onClick: openFolder,
            collapsible: true,
          },
        ]}
        loading={false}
        empty={false}
        emptyLabel="Empty"
        tree={<div>Tree content</div>}
      />,
    );

    // 常驻按钮不进任何容器查询分组；次要按钮只在 ≥280px 时露出，「更多」只在 <280px 时露出。
    expect(screen.getByRole("button", { name: "Search" }).parentElement).not.toHaveClass("hidden");
    expect(screen.getByRole("button", { name: "Open folder" }).parentElement).toHaveClass(
      "hidden",
      "@[280px]:flex",
    );
    const more = screen.getByRole("button", { name: "More actions" });
    expect(more.closest(".\\@\\[280px\\]\\:hidden")).not.toBeNull();

    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open folder" }));
    expect(openFolder).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
  });

  it("没给 overflowLabel 时不折叠", () => {
    render(
      <FileTreeColumnView
        title="Project"
        actions={[
          {
            id: "refresh",
            icon: <span>reload</span>,
            label: "Refresh",
            onClick: vi.fn(),
            collapsible: true,
          },
        ]}
        loading={false}
        empty={false}
        emptyLabel="Empty"
        tree={<div>Tree content</div>}
      />,
    );

    expect(screen.getByRole("button", { name: "Refresh" }).parentElement).not.toHaveClass("hidden");
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it.each([
    { loading: true, error: null, empty: false, expected: null },
    { loading: false, error: "Failed", empty: false, expected: "Failed" },
    { loading: false, error: null, empty: true, expected: "Empty" },
  ])("renders loading, error and empty states", ({ loading, error, empty, expected }) => {
    const { container } = render(
      <FileTreeColumnView
        title="Project"
        loading={loading}
        error={error}
        empty={empty}
        emptyLabel="Empty"
        tree={<div>Tree content</div>}
      />,
    );

    if (loading) expect(container.querySelector(".animate-spin")).not.toBeNull();
    else expect(screen.getByText(expected!)).toBeInTheDocument();
    expect(screen.queryByText("Tree content")).not.toBeInTheDocument();
  });
});
