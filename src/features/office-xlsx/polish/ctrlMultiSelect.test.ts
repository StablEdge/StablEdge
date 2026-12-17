import { describe, expect, it, vi } from "vitest";

import { initialSelection } from "../interaction/selectionModel";
import type { XlsxSelection, XlsxSelectionAction } from "../interaction/selectionTypes";
import type { XlsxGridApi, XlsxHit } from "../ui/gridTypes";
import { XLSX_MULTI_RANGE_ERROR, XLSX_MULTI_RANGE_MAX } from "./constants";
import { appendCellBlock, interceptCtrlSelect } from "./ctrlMultiSelect";

function fakeApi(start: XlsxSelection) {
  const actions: XlsxSelectionAction[] = [];
  const api = {
    selection: () => start,
    dispatch: (a: XlsxSelectionAction) => {
      actions.push(a);
    },
  } as unknown as XlsxGridApi;
  return { api, actions };
}

const cellHit = (row: number, col: number): XlsxHit => ({ area: "cell", row, col, pane: "main" });
/** jsdom 未必有 PointerEvent，只给被读到的字段。 */
const press = (init: Partial<Pick<PointerEvent, "ctrlKey" | "shiftKey" | "altKey" | "button">>) =>
  ({ button: 0, ctrlKey: false, shiftKey: false, altKey: false, ...init }) as PointerEvent;

describe("appendCellBlock", () => {
  it("keeps existing blocks, appends the new cell as active and clears the object", () => {
    const base: XlsxSelection = {
      ...initialSelection({ row: 1, col: 1 }),
      object: { objectId: "3" },
    };
    const out = appendCellBlock(base, { row: 5, col: 2 });
    expect(out).toEqual({
      selection: {
        ranges: [
          { r0: 1, c0: 1, r1: 1, c1: 1 },
          { r0: 5, c0: 2, r1: 5, c1: 2 },
        ],
        activeRange: 1,
        active: { row: 5, col: 2 },
        anchor: { row: 5, col: 2 },
        mode: "cells",
        object: null,
      },
    });
  });

  it("refuses past the block limit", () => {
    const full: XlsxSelection = {
      ...initialSelection(),
      ranges: Array.from({ length: XLSX_MULTI_RANGE_MAX }, (_, i) => ({
        r0: i,
        c0: 0,
        r1: i,
        c1: 0,
      })),
    };
    expect(appendCellBlock(full, { row: 0, col: 3 })).toEqual({
      error: XLSX_MULTI_RANGE_ERROR.TOO_MANY,
    });
  });
});

describe("interceptCtrlSelect", () => {
  it("ignores presses without Ctrl, with Shift, while editing or on objects", () => {
    const { api } = fakeApi(initialSelection());
    const deps = { api, isEditing: () => false };
    expect(interceptCtrlSelect(deps, cellHit(0, 0), press({}))).toBeNull();
    expect(
      interceptCtrlSelect(deps, cellHit(0, 0), press({ ctrlKey: true, shiftKey: true })),
    ).toBeNull();
    expect(
      interceptCtrlSelect(deps, { ...cellHit(0, 0), area: "object" }, press({ ctrlKey: true })),
    ).toBeNull();
    expect(
      interceptCtrlSelect(deps, { ...cellHit(0, 0), area: "corner" }, press({ ctrlKey: true })),
    ).toBeNull();
    expect(
      interceptCtrlSelect({ api, isEditing: () => true }, cellHit(0, 0), press({ ctrlKey: true })),
    ).toBeNull();
  });

  it("sets once, then drags only when the cell changes, and restores on cancel", () => {
    const start = initialSelection();
    const { api, actions } = fakeApi(start);
    const drag = interceptCtrlSelect(
      { api, isEditing: () => false },
      cellHit(2, 2),
      press({ ctrlKey: true }),
    );
    expect(drag).not.toBeNull();
    const move = press({});
    drag?.move(cellHit(2, 2), move);
    drag?.move(cellHit(4, 3), move);
    drag?.end(cellHit(4, 3), move);
    drag?.cancel();
    expect(actions.map((a) => a.type)).toEqual(["set", "drag", "drag", "set"]);
    expect(actions[2]).toEqual({ type: "drag", pos: { row: 4, col: 3 } });
    expect(actions[3]).toEqual({ type: "set", selection: start });
  });

  it("appends whole rows / cols from the headers and keeps extending over the cells", () => {
    const { api, actions } = fakeApi(initialSelection());
    const deps = { api, isEditing: () => false };
    const rows = interceptCtrlSelect(
      deps,
      { ...cellHit(7, 0), area: "rowHeader" },
      press({ ctrlKey: true }),
    );
    rows?.move(cellHit(9, 4), press({}));
    interceptCtrlSelect(deps, { ...cellHit(0, 3), area: "colHeader" }, press({ ctrlKey: true }));
    expect(actions).toEqual([
      { type: "selectRows", from: 7, to: 7, append: true },
      { type: "drag", pos: { row: 7, col: 0 } },
      { type: "drag", pos: { row: 9, col: 4 } },
      { type: "selectCols", from: 3, to: 3, append: true },
      { type: "drag", pos: { row: 0, col: 3 } },
    ]);
  });

  it("swallows the press and reports when the limit is reached", () => {
    const full: XlsxSelection = {
      ...initialSelection(),
      ranges: Array.from({ length: XLSX_MULTI_RANGE_MAX }, (_, i) => ({
        r0: i,
        c0: 0,
        r1: i,
        c1: 0,
      })),
    };
    const { api, actions } = fakeApi(full);
    const onRejected = vi.fn();
    const drag = interceptCtrlSelect(
      { api, isEditing: () => false, onRejected },
      cellHit(0, 5),
      press({ ctrlKey: true }),
    );
    expect(drag).not.toBeNull();
    expect(actions).toEqual([]);
    expect(onRejected).toHaveBeenCalledWith(XLSX_MULTI_RANGE_ERROR.TOO_MANY);
  });
});
