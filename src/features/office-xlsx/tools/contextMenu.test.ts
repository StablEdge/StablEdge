import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));

afterEach(() => {
  os.mac = false;
});
import type { XlsxSelection } from "../interaction/selectionTypes";
import {
  buildXlsxMenu,
  freezePanesLabel,
  XLSX_MENU_DIVIDER,
  type XlsxMenuContext,
  type XlsxMenuEntry,
  type XlsxMenuItem,
} from "./contextMenuModel";
import { menuSelectionForHit } from "./hitSelection";
import { spanText } from "./menuLabel";
import {
  guessHasHeader,
  headerResizeOp,
  pasteFormatsTarget,
  resolveToolAction,
  type XlsxCellKind,
  type XlsxToolActionContext,
} from "./toolActions";

const items = (entries: XlsxMenuEntry[]) =>
  entries.filter((e): e is XlsxMenuItem => e !== XLSX_MENU_DIVIDER);
const ids = (entries: XlsxMenuEntry[]) =>
  entries.map((e) => (e === XLSX_MENU_DIVIDER ? "-" : e.id));
const find = (entries: XlsxMenuEntry[], id: string) => items(entries).find((e) => e.id === id);

const baseCtx: XlsxMenuContext = {
  target: "cell",
  range: { r0: 4, c0: 2, r1: 7, c1: 4 },
  active: { row: 4, col: 2 },
  readOnly: false,
  hasCopySource: false,
  hiddenRows: [],
  hiddenCols: [],
};

function selection(range: XlsxSelection["ranges"][number], mode: XlsxSelection["mode"] = "cells") {
  const active = { row: range.r0, col: range.c0 };
  return { ranges: [range], activeRange: 0, active, anchor: active, mode, object: null };
}

describe("右键菜单内容", () => {
  it("单元格菜单的顺序（稿 3）", () => {
    expect(ids(buildXlsxMenu(baseCtx))).toEqual([
      "cut",
      "copy",
      "paste",
      "pasteSpecial",
      "-",
      "insert",
      "delete",
      "clear",
      "-",
      "sort",
      "freezePanes",
    ]);
  });

  it("插入 / 删除的二级菜单按选区大小", () => {
    const menu = buildXlsxMenu(baseCtx);
    const insert = find(menu, "insert")!.children!;
    expect(items(insert).map((e) => [e.label.params, e.action])).toEqual([
      [{ count: 4 }, { type: "insert", axis: "row", span: { from: 4, to: 7 } }],
      [{ count: 3 }, { type: "insert", axis: "col", span: { from: 2, to: 4 } }],
    ]);
    const del = items(find(menu, "delete")!.children!);
    expect(del[0]!.label.rows).toEqual({ from: 4, to: 7 });
    expect(del[1]!.label.cols).toEqual({ from: 2, to: 4 });
  });

  it("没有复制源时只粘贴格式置灰", () => {
    const sub = (ctx: XlsxMenuContext) =>
      find(find(buildXlsxMenu(ctx), "pasteSpecial")!.children!, "pasteFormats")!;
    expect(sub(baseCtx).disabled).toBe(true);
    expect(sub({ ...baseCtx, hasCopySource: true }).disabled).toBe(false);
  });

  it("快捷键提示：Windows Ctrl+C / Delete，macOS ⌘C / ⌦", () => {
    const shortcuts = () => {
      const menu = buildXlsxMenu(baseCtx);
      return ["cut", "copy", "paste", "clear"].map((id) => find(menu, id)?.shortcut);
    };
    expect(shortcuts()).toEqual(["Ctrl+X", "Ctrl+C", "Ctrl+V", "Delete"]);
    os.mac = true;
    expect(shortcuts()).toEqual(["⌘X", "⌘C", "⌘V", "⌦"]);
  });

  it("只读只剩复制", () => {
    expect(ids(buildXlsxMenu({ ...baseCtx, readOnly: true }))).toEqual(["copy"]);
  });

  it("列头菜单；没有隐藏列时取消隐藏置灰", () => {
    const ctx = {
      ...baseCtx,
      target: "colHeader" as const,
      range: { r0: 0, c0: 2, r1: 99, c1: 3 },
    };
    const menu = buildXlsxMenu(ctx);
    expect(ids(menu)).toEqual([
      "cut",
      "copy",
      "paste",
      "-",
      "insertCols",
      "deleteCols",
      "clear",
      "-",
      "colWidth",
      "hide",
      "unhide",
    ]);
    expect(find(menu, "unhide")!.disabled).toBe(true);
    const withHidden = buildXlsxMenu({ ...ctx, hiddenCols: [{ start: 3, end: 3 }] });
    expect(find(withHidden, "unhide")!.disabled).toBe(false);
  });

  it("行号菜单用行高", () => {
    const ctx = { ...baseCtx, target: "rowHeader" as const };
    expect(find(buildXlsxMenu(ctx), "rowHeight")!.action).toEqual({
      type: "sizeEditor",
      axis: "row",
      span: { from: 4, to: 7 },
    });
  });

  it("冻结窗格的说明以活动格为界；在 A1 时置灰", () => {
    expect(freezePanesLabel({ row: 4, col: 2 })).toMatchObject({
      rows: { from: 0, to: 3 },
      cols: { from: 0, to: 1 },
    });
    expect(freezePanesLabel({ row: 1, col: 0 }).cols).toBeUndefined();
    const menu = buildXlsxMenu({ ...baseCtx, active: { row: 0, col: 0 } });
    expect(find(menu, "freezePanes")!.disabled).toBe(true);
  });

  it("行列范围的写法", () => {
    expect(spanText("row", { from: 4, to: 7 }, "~")).toBe("5~8");
    expect(spanText("col", { from: 2, to: 2 }, "~")).toBe("C");
  });
});

describe("右键前定选区", () => {
  const bounds = { rowCount: 100, colCount: 10 };
  const sel = selection({ r0: 4, c0: 2, r1: 7, c1: 4 });

  it("点在选区里沿用", () => {
    const picked = menuSelectionForHit(sel, { area: "cell", row: 5, col: 3, pane: "main" }, bounds);
    expect(picked).toMatchObject({ target: "cell", dispatch: null, range: sel.ranges[0] });
  });

  it("点在外面先选中那一格", () => {
    const picked = menuSelectionForHit(
      sel,
      { area: "cell", row: 20, col: 0, pane: "main" },
      bounds,
    );
    expect(picked).toMatchObject({
      range: { r0: 20, c0: 0, r1: 20, c1: 0 },
      dispatch: { type: "click", pos: { row: 20, col: 0 }, shift: false, ctrl: false },
    });
  });

  it("行号：不在已选整行里就选中那一行", () => {
    const rows = selection({ r0: 4, c0: 0, r1: 7, c1: 9 }, "rows");
    const inside = menuSelectionForHit(
      rows,
      { area: "rowHeader", row: 6, col: 0, pane: "left" },
      bounds,
    );
    expect(inside?.dispatch).toBeNull();
    const outside = menuSelectionForHit(
      sel,
      { area: "rowHeader", row: 6, col: 0, pane: "left" },
      bounds,
    );
    expect(outside).toMatchObject({
      range: { r0: 6, c0: 0, r1: 6, c1: 9 },
      dispatch: { type: "selectRows", from: 6, to: 6 },
    });
  });

  it("对象和筛选按钮不出菜单", () => {
    expect(
      menuSelectionForHit(sel, { area: "object", row: 0, col: 0, pane: "main" }, bounds),
    ).toBeNull();
  });
});

describe("动作落成 op", () => {
  const kinds: Record<string, XlsxCellKind> = {
    "0,0": "text",
    "0,1": "text",
    "1,0": "text",
    "1,1": "number",
    "2,0": "text",
    "2,1": "number",
  };
  const ctx = (sel: XlsxSelection, copySource: XlsxToolActionContext["copySource"] = null) => ({
    sheetId: "s1",
    selection: sel,
    copySource,
    cellKind: (r: number, c: number) => kinds[`${r},${c}`] ?? "empty",
    rowCount: 100,
    colCount: 10,
  });

  it("只选一格排序时扩到连续数据区并提示", () => {
    const effect = resolveToolAction(
      { type: "sort", descending: true },
      ctx(selection({ r0: 1, c0: 1, r1: 1, c1: 1 })),
    );
    expect(effect).toEqual({
      kind: "ops",
      ops: [
        {
          kind: "xlsx_sort_range",
          sheet_id: "s1",
          range: "A1:B3",
          keys: [{ col: "B", descending: true }],
          has_header: true,
        },
      ],
      notice: { key: "office.xlsxTools.notice.sortExpanded", params: { range: "A1:B3" } },
    });
  });

  it("空白格排序什么都不做", () => {
    const effect = resolveToolAction(
      { type: "sort", descending: false },
      ctx(selection({ r0: 50, c0: 5, r1: 50, c1: 5 })),
    );
    expect(effect).toEqual({ kind: "none" });
  });

  it("标题行的猜法", () => {
    const kind = ctx(selection({ r0: 0, c0: 0, r1: 0, c1: 0 })).cellKind;
    expect(guessHasHeader({ r0: 0, c0: 0, r1: 2, c1: 1 }, kind)).toBe(true);
    expect(guessHasHeader({ r0: 1, c0: 0, r1: 2, c1: 1 }, kind)).toBe(false);
  });

  it("清除内容每块一条，清值保留样式", () => {
    const effect = resolveToolAction(
      { type: "clearContents" },
      ctx(selection({ r0: 0, c0: 0, r1: 1, c1: 1 })),
    );
    expect(effect).toEqual({
      kind: "ops",
      ops: [{ kind: "xlsx_set_range_values", sheet_id: "s1", range: "A1:B2", values: [[""]] }],
    });
  });

  it("只粘贴格式：目标只选一格时按源大小铺开", () => {
    expect(
      pasteFormatsTarget({ r0: 0, c0: 0, r1: 0, c1: 7 }, { r0: 9, c0: 0, r1: 9, c1: 0 }),
    ).toEqual({
      r0: 9,
      c0: 0,
      r1: 9,
      c1: 7,
    });
    const source = { sheetId: "s1", range: { r0: 0, c0: 0, r1: 0, c1: 1 } };
    const effect = resolveToolAction(
      { type: "pasteFormats" },
      ctx(selection({ r0: 5, c0: 0, r1: 5, c1: 0 }), source),
    );
    expect(effect).toMatchObject({ ops: [{ target_range: "A6:B6", source_range: "A1:B1" }] });
  });

  it("隐藏和取消隐藏", () => {
    const effect = resolveToolAction(
      { type: "unhide", axis: "col", span: { from: 2, to: 4 } },
      ctx(selection({ r0: 0, c0: 2, r1: 99, c1: 4 }, "cols")),
    );
    expect(effect).toMatchObject({
      ops: [{ kind: "xlsx_set_col_width", start_col: "C", end_col: "E", hidden: false }],
    });
  });
});

describe("拖表头改尺寸", () => {
  const cols = selection({ r0: 0, c0: 2, r1: 99, c1: 4 }, "cols");

  it("拖的是选中列里的一条时选中的一起改", () => {
    expect(headerResizeOp("s1", cols, "col", 3, 106)).toEqual({
      kind: "xlsx_set_col_width",
      sheet_id: "s1",
      start_col: "C",
      end_col: "E",
      width: 14.43,
    });
  });

  it("拖选区外的列只改那一列", () => {
    expect(headerResizeOp("s1", cols, "col", 7, 80)).toMatchObject({
      start_col: "H",
      end_col: "H",
    });
  });

  it("拖到 0 是隐藏；行高按磅", () => {
    expect(headerResizeOp("s1", cols, "row", 8, 0)).toMatchObject({
      kind: "xlsx_set_row_height",
      start_row: 9,
      hidden: true,
    });
    expect(headerResizeOp("s1", cols, "row", 8, 36)).toMatchObject({ height_pt: 27 });
  });
});
