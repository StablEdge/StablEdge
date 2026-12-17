import { describe, expect, it } from "vitest";
import { annotateMenuItems, withAnnotateItems } from "./annotateMenuModel";
import { buildXlsxMenu } from "./contextMenuModel";
import { disableClipboard } from "./hitSelection";
import { resolveToolAction } from "./toolActions";
import { XLSX_MENU_DIVIDER, type XlsxMenuContext, type XlsxMenuEntry } from "./toolTypes";

const ids = (entries: XlsxMenuEntry[]) =>
  entries.map((e) => (e === XLSX_MENU_DIVIDER ? "-" : e.id));
const find = (entries: XlsxMenuEntry[], id: string) =>
  entries.find((e) => e !== XLSX_MENU_DIVIDER && e.id === id);

const ctx: XlsxMenuContext = {
  target: "cell",
  range: { r0: 4, c0: 2, r1: 4, c1: 2 },
  active: { row: 4, col: 2 },
  readOnly: true,
  hasCopySource: false,
  hiddenRows: [],
  hiddenCols: [],
};

const QUOTE_IDS = ["copyRef", "quoteToChat", "annotate", "annotateToChat", "annotateNewChat"];

describe("右键菜单的选区引用五项", () => {
  it("五项的顺序与动作；没有对话分屏时两个「引用到对话」项置灰", () => {
    const off = annotateMenuItems(false);
    expect(ids(off)).toEqual(QUOTE_IDS);
    expect(off.map((e) => e.action)).toEqual([
      { type: "annotate", command: "copyRef" },
      { type: "annotate", command: "quote" },
      { type: "annotate", command: "annotate" },
      { type: "annotate", command: "toChat" },
      { type: "annotate", command: "newChat" },
    ]);
    expect(find(off, "quoteToChat")).toMatchObject({
      disabled: true,
      label: { key: "office.reference.toChat" },
    });
    expect(find(annotateMenuItems(true), "quoteToChat")).toMatchObject({ disabled: false });
    expect(find(off, "annotateToChat")).toMatchObject({ disabled: true });
    expect(find(annotateMenuItems(true), "annotateToChat")).toMatchObject({ disabled: false });
  });

  it("接在批 3 菜单末尾，中间一条分隔线；行号菜单也接", () => {
    expect(ids(withAnnotateItems(buildXlsxMenu(ctx), true))).toEqual(["copy", "-", ...QUOTE_IDS]);
    const header = withAnnotateItems(buildXlsxMenu({ ...ctx, target: "rowHeader" }), true);
    expect(ids(header).slice(-(QUOTE_IDS.length + 1))).toEqual(["-", ...QUOTE_IDS]);
  });

  it("没接剪贴板时只灰剪贴板项，引用五项照常可点", () => {
    const entries = disableClipboard(withAnnotateItems(buildXlsxMenu(ctx), true));
    expect(find(entries, "copy")).toMatchObject({ disabled: true });
    for (const id of QUOTE_IDS) expect(find(entries, id)).toMatchObject({ disabled: false });
  });

  it("点了交给宿主，不出 op", () => {
    const active = { row: 1, col: 1 };
    const selection = {
      ranges: [{ r0: 1, c0: 1, r1: 1, c1: 1 }],
      activeRange: 0,
      active,
      anchor: active,
      mode: "cells" as const,
      object: null,
    };
    const effect = resolveToolAction(
      { type: "annotate", command: "copyRef" },
      {
        sheetId: "s1",
        selection,
        copySource: null,
        cellKind: () => "empty",
        rowCount: 100,
        colCount: 10,
      },
    );
    expect(effect).toEqual({ kind: "annotate", command: "copyRef" });
  });
});
