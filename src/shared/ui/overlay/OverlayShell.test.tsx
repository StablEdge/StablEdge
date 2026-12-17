import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  ContextMenuShell,
  DropdownShell,
  contextMenuItemClass,
  overlayPanelProps,
} from ".";
import { BROWSER_NATIVE_SURFACE_SELECTOR } from "./browserAvoidance";

const browser = vi.hoisted(() => ({
  hook: vi.fn<(active: boolean) => void>(),
  suspend: vi.fn<() => void>(),
  resume: vi.fn<() => void>(),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: browser.hook,
  suspendBrowserViewsForOverlay: browser.suspend,
  resumeBrowserViewsForOverlay: browser.resume,
}));

/** 页面上有一块显示中的内置浏览器；jsdom 里浮层量不出尺寸，按压到处理（兜底让位）。 */
function mountBrowserSurface() {
  const surface = document.createElement("div");
  surface.setAttribute(BROWSER_NATIVE_SURFACE_SELECTOR.slice(1, -1), "");
  surface.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  document.body.appendChild(surface);
  return surface;
}

beforeEach(() => {
  browser.hook.mockClear();
  browser.suspend.mockClear();
  browser.resume.mockClear();
});
afterEach(() => {
  document.querySelector(BROWSER_NATIVE_SURFACE_SELECTOR)?.remove();
});

function DropdownHarness({ within }: { within?: "panel" }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="host" {...overlayPanelProps}>
      <DropdownShell
        within={within}
        open={open}
        onOpenChange={setOpen}
        matchTriggerWidth
        trigger={({ ref, getReferenceProps }) => (
          <button {...getReferenceProps()} ref={ref}>
            Open
          </button>
        )}
      >
        <button type="button">Choice</button>
      </DropdownShell>
    </div>
  );
}

describe("overlay primitives", () => {
  it("portals, positions, sizes and closes on Escape with focus restored", async () => {
    const user = userEvent.setup();
    render(<DropdownHarness />);

    const trigger = screen.getByRole("button", { name: "Open" });
    Object.defineProperty(trigger, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(40, 80, 160, 32),
    });

    await user.click(trigger);
    const panel = await screen.findByRole("listbox");
    // 没有显示中的浏览器：下拉按重叠判断，不动浏览器。
    expect(browser.suspend).not.toHaveBeenCalled();
    expect(browser.hook).not.toHaveBeenCalledWith(true);

    expect(screen.getByTestId("host")).not.toContainElement(panel);
    expect(document.body).toContainElement(panel);
    // 标题栏靠这个标记区分「窗口拖拽区」与「控件」；弹层面板必须默认带上。
    expect(panel).toHaveAttribute("data-window-control", "true");
    expect(panel.style.position).toBe("fixed");
    expect(panel.dataset.overlayPlacement).toMatch(/^(top|bottom)-start$/);
    await waitFor(() => expect(panel.style.maxHeight).not.toBe(""));

    screen.getByRole("button", { name: "Choice" }).focus();
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });
    expect(panel.style.maxWidth).toBe("");
  });

  it("压到浏览器（量不出尺寸也算）才让位，关上后恢复", async () => {
    mountBrowserSurface();
    const user = userEvent.setup();
    render(<DropdownHarness />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("listbox");
    await waitFor(() => expect(browser.suspend).toHaveBeenCalledTimes(1));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    await waitFor(() => expect(browser.resume).toHaveBeenCalledTimes(1));
  });

  it('within="panel"：宽度上限取所属面板', async () => {
    const user = userEvent.setup();
    render(<DropdownHarness within="panel" />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    const panel = await screen.findByRole("listbox");
    await waitFor(() => expect(panel.style.maxWidth).toMatch(/px$/));
  });

  it("closes on an outside pointer press", async () => {
    const user = userEvent.setup();
    render(<DropdownHarness />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    await user.click(document.body);

    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  });

  it("positions a context menu from a virtual pointer anchor", async () => {
    render(
      <ContextMenuShell open onOpenChange={() => undefined} pointerAnchor={{ x: 120, y: 90 }}>
        Context action
      </ContextMenuShell>,
    );

    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu.style.top).not.toBe(""));
    expect(menu.style.position).toBe("fixed");
    expect(menu).toHaveClass("border-line", "bg-surface-overlay", "shadow-xl");
    expect(contextMenuItemClass()).toContain("hover:bg-surface-hover");
    expect(contextMenuItemClass({ danger: true })).toContain("hover:bg-danger-soft");
    expect(CONTEXT_MENU_DIVIDER_CLASS).toContain("bg-line");
    // 右键菜单本来就盖全屏：一打开就让位，不量重叠。
    expect(browser.hook).toHaveBeenLastCalledWith(true);
  });

  it("stacks above modals unless the caller picks its own layer", async () => {
    // 弹窗里的选择器同样 portal 到 body；层级不高于 z-modal 就整块压在遮罩后面。
    const { rerender } = render(
      <DropdownShell open onOpenChange={() => undefined}>
        Choice
      </DropdownShell>,
    );
    const panel = await screen.findByRole("listbox");
    expect(Number(panel.style.zIndex)).toBeGreaterThan(100);

    rerender(
      <DropdownShell open onOpenChange={() => undefined} className="z-[10002]">
        Choice
      </DropdownShell>,
    );
    expect((await screen.findByRole("listbox")).style.zIndex).toBe("");
  });
});
