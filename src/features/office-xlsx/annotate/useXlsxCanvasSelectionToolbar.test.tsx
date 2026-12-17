// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MutableRefObject } from "react";
import type {
  EditorSelectionToolbarHandle,
  EditorSelectionToolbarProps,
} from "../../editor/selection-toolbar";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxContextMenuState } from "../tools/XlsxContextMenu";
import { XLSX_MENU_DIVIDER } from "../tools/toolTypes";
import type { XlsxGridApi, XlsxHit, XlsxOverlayDecoration } from "../ui/gridTypes";
import { XLSX_ANNOTATION_DECORATION_ID } from "./constants";
import { useXlsxCanvasSelectionToolbar } from "./useXlsxCanvasSelectionToolbar";
import type { XlsxAnnotationAnchor } from "./useXlsxGridSelectionToolbar";

type ToolbarProps = EditorSelectionToolbarProps<XlsxAnnotationAnchor>;

/** 网格根元素：滚动层 > 占位块（同 XlsxCanvasGrid 的结构），挂在文档里收指针事件。 */
function mountGrid(sel: { current: XlsxSelection }) {
  const root = document.createElement("div");
  const scroller = document.createElement("div");
  const spacer = document.createElement("div");
  scroller.appendChild(spacer);
  root.appendChild(scroller);
  document.body.appendChild(root);
  root.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect;
  const api = {
    sheetId: "s1",
    rootElement: () => root,
    selection: () => sel.current,
    dispatch: vi.fn(),
    cellRect: ({ row, col }: { row: number; col: number }) => ({
      x: col * 10,
      y: row * 20,
      w: 10,
      h: 20,
      pane: "main",
    }),
  } as unknown as XlsxGridApi;
  return { root, scroller, spacer, apiRef: { current: api } };
}

function cells(r0: number, c0: number, r1: number, c1: number): XlsxSelection {
  return {
    ranges: [{ r0, c0, r1, c1 }],
    activeRange: 0,
    active: { row: r0, col: c0 },
    anchor: { row: r0, col: c0 },
    mode: "cells",
    object: null,
  };
}

function setup(sel: { current: XlsxSelection }, editing = false) {
  const grid = mountGrid(sel);
  const query = vi.fn(async () => ({ kind: "rangeText", tsv: "1\t2", html: "" }));
  const session = { path: "D:/w/a.xlsx", query } as unknown as XlsxSessionHandle;
  const base = [{ id: "polish", order: 20, draw: vi.fn() }] as unknown as XlsxOverlayDecoration[];
  const hook = renderHook(() =>
    useXlsxCanvasSelectionToolbar({
      session,
      sheetId: "s1",
      sheetName: "Data",
      gridApiRef: grid.apiRef,
      isEditing: () => editing,
      baseDecorations: base,
    }),
  );
  return { ...grid, query, base, ...hook };
}

const props = (result: { current: { toolbar: { props: unknown } } }) =>
  result.current.toolbar.props as ToolbarProps;
const menuState = (result: { current: { menu: { props: unknown } } }) =>
  (result.current.menu.props as { menu: XlsxContextMenuState | null }).menu;

/** 等 worker 取数和后面的 then 落定。 */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const cellHit = (row: number, col: number): XlsxHit => ({ area: "cell", row, col, pane: "main" });

/** 在网格里按下又松开，等读选区的那一轮和 worker 取数回来。 */
async function clickGrid(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    // 第一轮：松手后读选区；第二轮：worker 取数和后面的 then 都已落定
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useXlsxCanvasSelectionToolbar", () => {
  it("网格里松手后向 worker 取文字，交出带 xlsx 引用的快照", async () => {
    const sel = { current: cells(1, 0, 2, 1) };
    const { scroller, spacer, query, result } = setup(sel);
    await clickGrid(scroller);
    expect(query).toHaveBeenCalledWith({
      kind: "rangeText",
      sheetId: "s1",
      ranges: [{ r0: 1, c0: 0, r1: 2, c1: 1 }],
    });
    const snap = props(result).selection;
    expect(snap).toMatchObject({
      text: "1\t2",
      rect: { left: 100, top: 70, right: 120, bottom: 110 },
      anchor: { sheetId: "s1", range: { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 } },
    });
    expect(snap?.ref).toMatchObject({ kind: "xlsx", label: expect.stringContaining("Data") });
    // 滚动层一滚就收：它包含这个根
    expect(props(result).scrollRootRef?.current).toBe(spacer);

    // 同一块再点：沿用旧对象，不重新取数
    await clickGrid(scroller);
    expect(props(result).selection).toBe(snap);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("块太大不取文字，用「表名 区域」代替；正在编辑格子时不出", async () => {
    const big = { current: cells(0, 0, 9999, 9) };
    const first = setup(big);
    await clickGrid(first.scroller);
    expect(first.query).not.toHaveBeenCalled();
    expect(props(first.result).selection?.text).toContain("Data");
    first.unmount();

    const editingCase = setup({ current: cells(0, 0, 1, 1) }, true);
    await clickGrid(editingCase.scroller);
    expect(props(editingCase.result).selection).toBeNull();
  });

  it("单击一个格子不弹（挪光标、准备输入）", async () => {
    const { scroller, query, result } = setup({ current: cells(3, 2, 3, 2) });
    await clickGrid(scroller);
    expect(props(result).selection).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("网格外点、不带 Shift 的按键不出 / 收掉浮条", async () => {
    const sel = { current: cells(0, 0, 1, 1) };
    const { scroller, result } = setup(sel);
    await clickGrid(document.body);
    expect(props(result).selection).toBeNull();

    await clickGrid(scroller);
    expect(props(result).selection).not.toBeNull();
    act(() => {
      scroller.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowDown" }));
    });
    expect(props(result).selection).toBeNull();
  });

  it("批 3 菜单的引用项：按网格当前选区取快照，单格也交给浮条写备注", async () => {
    const { result } = setup({ current: cells(3, 2, 3, 2) });
    const handle = { openNote: vi.fn(), run: vi.fn(() => true), quote: vi.fn(() => true) };
    const ref = props(result)
      .handleRef as MutableRefObject<EditorSelectionToolbarHandle<XlsxAnnotationAnchor> | null>;
    ref.current = handle;
    act(() => result.current.runCommand("toChat"));
    await settle();
    expect(handle.openNote).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "1\t2",
        anchor: { sheetId: "s1", range: { minRow: 3, maxRow: 3, minCol: 2, maxCol: 2 } },
      }),
      "toChat",
    );

    // 「引用到对话」走浮条的 quote 入口，不写备注、不建标注。
    act(() => result.current.runCommand("quote"));
    await settle();
    expect(handle.quote).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: expect.objectContaining({
          // 定位是 1 基：第 4 行第 3 列（网格选区 0 基 3,2）
          locator: expect.objectContaining({ kind: "xlsx", startRow: 4, startCol: 3 }),
        }),
      }),
    );
    expect(handle.openNote).toHaveBeenCalledTimes(1);
  });

  it("只读视图右键：点在选区外先选中那一格再弹菜单；点行号列头不弹", async () => {
    const { apiRef, query, result } = setup({ current: cells(0, 0, 1, 1) });
    act(() => result.current.onContextMenu(cellHit(5, 3), { x: 30, y: 40 }));
    await settle();
    expect(apiRef.current.dispatch).toHaveBeenCalledWith({
      type: "click",
      pos: { row: 5, col: 3 },
      shift: false,
      ctrl: false,
    });
    expect(query).toHaveBeenCalledWith({
      kind: "rangeText",
      sheetId: "s1",
      ranges: [{ r0: 5, c0: 3, r1: 5, c1: 3 }],
    });
    expect(menuState(result)).toMatchObject({ x: 30, y: 40 });
    expect(menuState(result)?.entries.map((e) => (e === XLSX_MENU_DIVIDER ? "-" : e.id))).toEqual([
      "copyRef",
      "quoteToChat",
      "annotate",
      "annotateToChat",
      "annotateNewChat",
    ]);

    const header = setup({ current: cells(0, 0, 1, 1) });
    act(() =>
      header.result.current.onContextMenu(
        { ...cellHit(5, 0), area: "rowHeader" },
        {
          x: 1,
          y: 1,
        },
      ),
    );
    await settle();
    expect(menuState(header.result)).toBeNull();
  });

  it("标注高亮追加在已有装饰后面", () => {
    const { base, result } = setup({ current: cells(0, 0, 0, 0) });
    expect(result.current.decorations).toBe(base);
    act(() => {
      props(result).session.add({
        anchor: { sheetId: "s1", range: { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 } },
        ref: null,
        quote: "1",
        note: "",
        color: "yellow",
      });
    });
    const decorations = result.current.decorations ?? [];
    expect(decorations).toHaveLength(2);
    expect(decorations[0]).toBe(base[0]);
    expect(decorations[1]?.id).toBe(XLSX_ANNOTATION_DECORATION_ID);
  });
});
