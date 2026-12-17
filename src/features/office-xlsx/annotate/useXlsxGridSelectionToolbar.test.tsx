// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MutableRefObject, MouseEvent as ReactMouseEvent } from "react";
import type {
  EditorSelectionToolbarHandle,
  EditorSelectionToolbarProps,
} from "../../editor/selection-toolbar";
import type { XlsxContextMenuState } from "../tools/XlsxContextMenu";
import type { XlsxToolAction } from "../tools/toolTypes";
import {
  useXlsxGridSelectionToolbar,
  type XlsxAnnotationAnchor,
} from "./useXlsxGridSelectionToolbar";

const copyXlsxSelection = vi.hoisted(() => vi.fn(() => true));

vi.mock("./xlsxSelectionRect", () => ({
  xlsxSelectionRect: (grid: HTMLElement) =>
    grid.dataset.empty ? null : { top: 10, bottom: 30, left: 5, right: 80 },
}));
vi.mock("./xlsxClipboardRef", () => ({ copyXlsxSelection }));

/** 浮条元素上我们交进去的几项（只看这些，不渲染浮条）。 */
type ToolbarProps = EditorSelectionToolbarProps<XlsxAnnotationAnchor>;
type MenuProps = {
  menu: XlsxContextMenuState | null;
  onClose: () => void;
  onRun: (action: XlsxToolAction) => void;
};

const range = { minRow: 0, maxRow: 1, minCol: 0, maxCol: 2 };

function settled(grid: HTMLElement, r = range) {
  return () => ({ sheetId: "s1", range: r, text: "a\tb", ref: null, grid });
}

type HookResult = { current: ReturnType<typeof useXlsxGridSelectionToolbar> };

function toolbarProps(result: HookResult) {
  return result.current.toolbar.props as ToolbarProps;
}

function menuProps(result: HookResult) {
  return result.current.menu.props as MenuProps;
}

/** 不渲染浮条：给 handleRef 挂上探针，看菜单怎么调共用件的外部入口。 */
function attachHandle(result: HookResult) {
  const handle = { openNote: vi.fn(), run: vi.fn(() => true), quote: vi.fn(() => true) };
  const ref = toolbarProps(result)
    .handleRef as MutableRefObject<EditorSelectionToolbarHandle<XlsxAnnotationAnchor> | null>;
  ref.current = handle;
  return handle;
}

function contextMenu(target: EventTarget = document.createElement("div")) {
  const preventDefault = vi.fn();
  const event = { target, clientX: 40, clientY: 60, preventDefault };
  return { event: event as unknown as ReactMouseEvent, preventDefault };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useXlsxGridSelectionToolbar", () => {
  it("松手后读一次选区出快照；同一块再松手沿用旧对象", () => {
    const grid = document.createElement("div");
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    expect(toolbarProps(result).selection).toBeNull();

    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid));
      vi.runAllTimers();
    });
    const first = toolbarProps(result).selection;
    expect(first).toMatchObject({
      rect: { top: 10, bottom: 30, left: 5, right: 80 },
      text: "a\tb",
      anchor: { sheetId: "s1", range },
    });
    expect(toolbarProps(result).scrollRootRef?.current).toBe(grid);

    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid, { ...range }));
      vi.runAllTimers();
    });
    expect(toolbarProps(result).selection).toBe(first);

    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid, { ...range, maxCol: 3 }));
      vi.runAllTimers();
    });
    expect(toolbarProps(result).selection).not.toBe(first);
  });

  it("算不出矩形（选区不在可见格里）时不出浮条；标注完收掉快照", () => {
    const grid = document.createElement("div");
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid));
      vi.runAllTimers();
    });
    act(() => toolbarProps(result).onDone?.());
    expect(toolbarProps(result).selection).toBeNull();

    grid.dataset.empty = "1";
    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid));
      vi.runAllTimers();
    });
    expect(toolbarProps(result).selection).toBeNull();
  });

  it("只选中一个格子时不弹", () => {
    const grid = document.createElement("div");
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    act(() => {
      result.current.gridProps.selectionEvents.onSettled(
        settled(grid, { minRow: 4, maxRow: 4, minCol: 2, maxCol: 2 }),
      );
      vi.runAllTimers();
    });
    expect(toolbarProps(result).selection).toBeNull();
  });

  it("右键对当前选区（单格也算）弹引用五项；标注三项交给浮条直接写备注", () => {
    const grid = document.createElement("div");
    const single = { minRow: 4, maxRow: 4, minCol: 2, maxCol: 2 };
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    const handle = attachHandle(result);
    const { event, preventDefault } = contextMenu();
    act(() => result.current.gridProps.selectionEvents.onMenu(event, settled(grid, single)));
    expect(preventDefault).toHaveBeenCalled();
    const menu = menuProps(result).menu;
    expect(menu).toMatchObject({ x: 40, y: 60 });
    const ids = menu?.entries.map((entry) => (typeof entry === "string" ? entry : entry.id));
    expect(ids).toEqual([
      "copyRef",
      "quoteToChat",
      "annotate",
      "annotateToChat",
      "annotateNewChat",
    ]);

    act(() => menuProps(result).onRun({ type: "annotate", command: "newChat" }));
    expect(handle.openNote).toHaveBeenCalledWith(
      expect.objectContaining({ text: "a\tb", anchor: { sheetId: "s1", range: single } }),
      "newChat",
    );
    expect(toolbarProps(result).scrollRootRef?.current).toBe(grid);

    act(() => menuProps(result).onRun({ type: "annotate", command: "copyRef" }));
    expect(copyXlsxSelection).toHaveBeenCalledWith("a\tb", null);
  });

  it("格内编辑框里右键、算不出矩形时不弹，留给系统菜单", () => {
    const grid = document.createElement("div");
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    const input = contextMenu(document.createElement("input"));
    act(() => result.current.gridProps.selectionEvents.onMenu(input.event, settled(grid)));
    expect(input.preventDefault).not.toHaveBeenCalled();

    grid.dataset.empty = "1";
    const hidden = contextMenu();
    act(() => result.current.gridProps.selectionEvents.onMenu(hidden.event, settled(grid)));
    expect(hidden.preventDefault).not.toHaveBeenCalled();
    expect(menuProps(result).menu).toBeNull();
  });

  it("切表丢掉快照", () => {
    const grid = document.createElement("div");
    const { result, rerender } = renderHook(
      ({ sheet }) => useXlsxGridSelectionToolbar("a.xlsx", sheet),
      { initialProps: { sheet: "s1" } },
    );
    act(() => {
      result.current.gridProps.selectionEvents.onSettled(settled(grid));
      vi.runAllTimers();
    });
    expect(toolbarProps(result).selection).not.toBeNull();
    rerender({ sheet: "s2" });
    expect(toolbarProps(result).selection).toBeNull();
  });

  it("标注清单换成网格高亮（按表、按区域、带颜色）", () => {
    const { result } = renderHook(() => useXlsxGridSelectionToolbar("a.xlsx", "s1"));
    act(() => {
      toolbarProps(result).session.add({
        anchor: { sheetId: "s2", range },
        ref: null,
        quote: "a",
        note: "看这里",
        color: "blue",
      });
    });
    const [mark] = result.current.gridProps.annotations;
    expect(mark).toMatchObject({ sheetId: "s2", range, color: "blue" });
    expect(mark?.id).toBeTruthy();
  });
});
