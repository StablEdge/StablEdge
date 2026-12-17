import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileContextMenu, type FileMenuHandlers } from "./FileContextMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FileContextMenu overlay positioning", () => {
  it("measures and flips a menu opened at the bottom-right corner", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute("role") === "menu") return new DOMRect(0, 0, 180, 320);
      return new DOMRect(0, 0, 0, 0);
    });

    const handlers = Object.fromEntries(
      [
        "onNewFile",
        "onNewFolder",
        "onOpen",
        "onReveal",
        "onRename",
        "onDelete",
        "onCopy",
        "onCopyToSystemClipboard",
        "onPaste",
        "onCopyAbsPath",
        "onCopyRelPath",
        "onRefresh",
        "onExpandAll",
        "onCollapseAll",
      ].map((name) => [name, vi.fn()]),
    ) as unknown as FileMenuHandlers;

    render(
      <FileContextMenu
        menu={{ x: 792, y: 592, target: { kind: "empty", path: "D:\\" } }}
        canPaste={false}
        menuRef={{ current: null }}
        closeMenu={vi.fn()}
        handlers={handlers}
      />,
    );

    const menu = screen.getByRole("menu");
    await waitFor(() => expect(menu.dataset.overlayPlacement).toBe("left-end"));
    expect(menu.style.maxHeight).toBe("var(--overlay-available-height)");
    expect(menu.style.getPropertyValue("--overlay-available-height")).not.toBe("");
    expect(menu).toHaveClass("overflow-y-auto");
  });
});
