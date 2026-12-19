import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCommand: invokeMock }));

import { CMD } from "../../platform/commands";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { CustomTitlebar } from "./CustomTitlebar";
import { TITLEBAR_GRID_CLASS } from "./titlebarLayout";

function TitlebarWithMenu({ onSelect }: { onSelect: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <CustomTitlebar
      variant="solid"
      rightContent={
        <div data-window-control="true">
          <DropdownShell
            open={open}
            onOpenChange={setOpen}
            role="menu"
            trigger={({ ref, getReferenceProps }) => (
              <button {...getReferenceProps()} ref={ref} type="button">
                Layouts
              </button>
            )}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onSelect();
              }}
            >
              Code layout
            </button>
          </DropdownShell>
        </div>
      }
    />
  );
}

function calledWith(command: string): boolean {
  return invokeMock.mock.calls.some(([name]) => name === command);
}

describe("标题栏内的弹层", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(true);
  });

  // 弹层 portal 到 body，但 React 合成事件仍沿组件树冒到标题栏；面板缺少窗口控件
  // 标记时，点菜单项会被当成拖窗口——最大化窗口被还原，菜单项的 click 也丢了。
  it("点击菜单项只执行菜单动作，不会拖动窗口", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<TitlebarWithMenu onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Layouts" }));
    await user.click(await screen.findByRole("menuitem", { name: "Code layout" }));

    expect(onSelect).toHaveBeenCalledOnce();
    expect(calledWith(CMD.WINDOW_START_DRAGGING)).toBe(false);
  });

  it("双击菜单项不会切换最大化", async () => {
    const user = userEvent.setup();
    render(<TitlebarWithMenu onSelect={() => undefined} />);

    await user.click(screen.getByRole("button", { name: "Layouts" }));
    await user.dblClick(await screen.findByRole("menuitem", { name: "Code layout" }));

    expect(calledWith(CMD.WINDOW_TOGGLE_MAXIMIZE)).toBe(false);
  });

  it("有居中槽时走三列网格：两侧守住内容宽度，中间夹在两组按钮之间", () => {
    const { container } = render(
      <CustomTitlebar
        variant="solid"
        centerContent={<span>Search</span>}
        rightContent={<span>R</span>}
      >
        <span>L</span>
      </CustomTitlebar>,
    );
    const bar = container.firstElementChild as HTMLElement;
    expect(bar.className).toContain(TITLEBAR_GRID_CLASS);
    expect(Array.from(bar.children).map((cell) => cell.textContent)).toEqual([
      "L",
      "Search",
      expect.stringContaining("R"),
    ]);
    expect(bar.children[1]).toHaveClass("@container");
  });

  it("没有居中槽时保持原来的弹性布局", () => {
    const { container } = render(<CustomTitlebar variant="solid" />);
    expect(container.firstElementChild?.className).not.toContain(TITLEBAR_GRID_CLASS);
  });

  it("居中搜索槽不会触发窗口拖动", async () => {
    const onSearch = vi.fn();
    render(
      <CustomTitlebar
        variant="solid"
        centerContent={
          <button type="button" onClick={onSearch}>
            Search
          </button>
        }
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(onSearch).toHaveBeenCalledOnce();
    expect(calledWith(CMD.WINDOW_START_DRAGGING)).toBe(false);
  });

  it("原生拖拽期间暂停动态效果，结束后恢复", async () => {
    let finishDrag: (() => void) | undefined;
    invokeMock.mockImplementation((command) => {
      if (command !== CMD.WINDOW_START_DRAGGING) return Promise.resolve(false);
      return new Promise<void>((resolve) => {
        finishDrag = resolve;
      });
    });
    const { container } = render(<CustomTitlebar variant="solid" />);
    fireEvent.mouseDown(container.firstElementChild as Element, { button: 0, detail: 1 });
    expect(document.documentElement).toHaveClass("sd-window-dragging");
    finishDrag?.();
    await waitFor(() => expect(document.documentElement).not.toHaveClass("sd-window-dragging"));
  });

  it("右侧窗口控制区紧贴窗口边缘，不给关闭按钮保留额外 padding", () => {
    const { container } = render(<CustomTitlebar variant="solid" />);

    expect(container.firstElementChild).not.toHaveClass("pr-1");
  });
});

describe("最大化按钮状态", () => {
  beforeEach(() => invokeMock.mockReset());

  // 拖到屏幕边缘贴边最大化、拖动标题栏退出最大化都由系统完成，不经过按钮。
  it("系统改变最大化状态后，随窗口尺寸变化同步按钮与回调", async () => {
    let maximized = false;
    invokeMock.mockImplementation(async (command: string) =>
      command === CMD.WINDOW_IS_MAXIMIZED ? maximized : undefined,
    );
    const onMaximizedChange = vi.fn();
    render(<CustomTitlebar variant="solid" onMaximizedChange={onMaximizedChange} />);
    await waitFor(() => expect(onMaximizedChange).toHaveBeenLastCalledWith(false));

    maximized = true;
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(onMaximizedChange).toHaveBeenLastCalledWith(true));

    maximized = false;
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(onMaximizedChange).toHaveBeenLastCalledWith(false));
  });
});
