/** 工具栏：placement 的 DOM 顺序、窄宽度收进「更多」、打开方式菜单向上展开。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MediaToolbar } from "./MediaToolbar";
import { toolbarMenuAnchor } from "./mediaViewerLayout";
import { MediaViewerFrame } from "./MediaViewerFrame";
import {
  MEDIA_MORE_MENU_PLACEMENT,
  MEDIA_OPEN_WITH_MENU_PLACEMENT,
  MEDIA_TOOLBAR_PLACEMENT,
  type MediaToolbarPlacement,
} from "./mediaViewerConstants";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const NARROW = 200;
const WIDE = 900;

function frame(placement: MediaToolbarPlacement) {
  render(
    <div data-testid="root">
      <MediaViewerFrame
        title="t"
        stage={<span />}
        toolbar={<span data-testid="bar" />}
        placement={placement}
      />
    </div>,
  );
  return Array.from(screen.getByTestId("root").children).map((el) =>
    el.getAttribute("data-testid"),
  );
}

describe("MediaToolbar placement", () => {
  it("bottom：文件名行 → 舞台 → 工具栏行", () => {
    expect(frame("bottom")).toEqual([
      "media-viewer-title",
      "media-viewer-stage",
      "media-toolbar-row",
    ]);
  });

  it("top：文件名行 → 工具栏行 → 舞台", () => {
    expect(frame("top")).toEqual(["media-viewer-title", "media-toolbar-row", "media-viewer-stage"]);
  });

  it("菜单朝图片一侧展开：bottom 向上、top 向下", () => {
    expect(MEDIA_TOOLBAR_PLACEMENT).toBe("bottom");
    expect(MEDIA_OPEN_WITH_MENU_PLACEMENT.bottom).toBe("top-start");
    expect(MEDIA_OPEN_WITH_MENU_PLACEMENT.top).toBe("bottom-start");
    expect(MEDIA_MORE_MENU_PLACEMENT.bottom).toBe("top-end");
    const rect = new DOMRect(10, 500, 30, 32);
    expect(toolbarMenuAnchor(rect, "bottom")).toEqual({ x: 10, y: 500 });
    expect(toolbarMenuAnchor(rect, "top")).toEqual({ x: 10, y: 532 });
  });
});

describe("MediaToolbar 窄宽度", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("放不下时右侧动作组收进「更多」，收起的项能在菜单里点到", () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get");
    const client = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    scroll.mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? WIDE : 0;
    });
    client.mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? NARROW : NARROW;
    });
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <MediaToolbar
        testId="bar"
        label="bar"
        actions={[{ id: "saveAs", text: true, label: "save", onSelect: onSave }]}
        closeLabel="close"
        onClose={onClose}
      />,
    );
    const bar = screen.getByTestId("bar");
    expect(bar.dataset.collapsed).toBe("true");
    expect(screen.queryByTestId("media-toolbar-actions")).toBeNull();
    expect(screen.getByRole("button", { name: "close" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.more" }));
    const menu = screen.getByTestId("media-toolbar-more-menu");
    expect(menu.dataset.requestedPlacement).toBe("top-end");
    fireEvent.click(screen.getByRole("menuitem", { name: "save" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("放得下时动作组直接显示", () => {
    render(
      <MediaToolbar
        testId="bar"
        label="bar"
        actions={[{ id: "saveAs", text: true, label: "save", onSelect: vi.fn() }]}
        closeLabel="close"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("bar").dataset.collapsed).toBe("false");
    expect(screen.getByRole("button", { name: "save" })).toBeInTheDocument();
  });
});
