import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));

afterEach(() => {
  os.mac = false;
});

import type { XlsxSelectionAction } from "../interaction/selectionTypes";
import type { XlsxGridApi, XlsxHit, XlsxRect } from "../ui/gridTypes";
import { XLSX_FILL_MODE, XLSX_OP_FILL_RANGE } from "./constants";
import { selectionOfRange } from "./fillHandle";
import type { XlsxRunOps } from "./gridBridge";
import { isFillToggleModifier, useXlsxFillHandle } from "./useXlsxFillHandle";

const CELL_W = 64;
const CELL_H = 20;
const SOURCE = { r0: 0, c0: 0, r1: 1, c1: 0 }; // A1:A2

function cellRect(pos: { row: number; col: number }): XlsxRect {
  return { x: pos.col * CELL_W, y: pos.row * CELL_H, w: CELL_W, h: CELL_H };
}

function setup(options: { readOnly?: boolean; withRunOps?: boolean; editing?: boolean } = {}) {
  const actions: XlsxSelectionAction[] = [];
  const root = document.createElement("div");
  const api = {
    sheetId: "s1",
    selection: () => selectionOfRange(SOURCE),
    dispatch: (a: XlsxSelectionAction) => actions.push(a),
    cellRect,
    rootElement: () => root,
    requestRepaint: vi.fn(),
    scrollIntoView: vi.fn(),
  } as unknown as XlsxGridApi;
  const runOps = vi.fn<XlsxRunOps>(() => Promise.resolve());
  const { result } = renderHook(() =>
    useXlsxFillHandle({
      sheetId: "s1",
      gridApiRef: { current: api },
      readOnly: options.readOnly ?? false,
      isEditing: () => options.editing ?? false,
      runOps: options.withRunOps === false ? undefined : runOps,
    }),
  );
  return { result, runOps, actions };
}

/** 按下点：A2 右下角（手柄中心）。 */
const CORNER_X = CELL_W;
const CORNER_Y = 2 * CELL_H;

/** jsdom 不一定有 PointerEvent，用到的字段 MouseEvent 都有。 */
function pointer(x: number, y: number, extra: MouseEventInit = {}): PointerEvent {
  return new MouseEvent("pointerdown", {
    clientX: x,
    clientY: y,
    button: 0,
    ...extra,
  }) as PointerEvent;
}

const hitAt = (row: number, col: number): XlsxHit => ({ area: "cell", row, col, pane: "main" });

describe("useXlsxFillHandle", () => {
  it("takes over a press on the handle and submits one fill op on release", async () => {
    const { result, runOps, actions } = setup();
    const drag = result.current.interceptFill(hitAt(1, 0), pointer(CORNER_X - 1, CORNER_Y - 1));
    expect(drag).not.toBeNull();
    drag?.move(hitAt(4, 0), pointer(0, 0));
    drag?.end(hitAt(4, 0), pointer(0, 0, { ctrlKey: true }));
    expect(runOps).toHaveBeenCalledWith([
      {
        kind: XLSX_OP_FILL_RANGE,
        sheet_id: "s1",
        source: "A1:A2",
        target: "A1:A5",
        mode: XLSX_FILL_MODE.SERIES,
      },
    ]);
    await waitFor(() => expect(actions).toHaveLength(1));
    expect(actions[0]).toEqual({
      type: "set",
      selection: selectionOfRange({ r0: 0, c0: 0, r1: 4, c1: 0 }),
    });
  });

  it("切换键：Windows Ctrl、macOS ⌥", () => {
    expect(isFillToggleModifier({ ctrlKey: true, altKey: false }, false)).toBe(true);
    expect(isFillToggleModifier({ ctrlKey: false, altKey: true }, false)).toBe(false);
    expect(isFillToggleModifier({ ctrlKey: false, altKey: true }, true)).toBe(true);
    expect(isFillToggleModifier({ ctrlKey: true, altKey: false }, true)).toBe(false);
  });

  it("Windows 按下带 Alt 不接管（原口径）", () => {
    const { result } = setup();
    const press = pointer(CORNER_X - 1, CORNER_Y - 1, { altKey: true });
    expect(result.current.interceptFill(hitAt(1, 0), press)).toBeNull();
  });

  it("macOS：按着 ⌥ 也接管，松手带 ⌥ 等同 Windows 的 Ctrl、带 ⌃ 等同不带", () => {
    const released = (extra: MouseEventInit) => {
      const { result, runOps } = setup();
      const press = pointer(CORNER_X - 1, CORNER_Y - 1, { altKey: extra.altKey });
      const drag = result.current.interceptFill(hitAt(1, 0), press);
      expect(drag).not.toBeNull();
      drag?.move(hitAt(4, 0), pointer(0, 0));
      drag?.end(hitAt(4, 0), pointer(0, 0, extra));
      return runOps.mock.calls[0]?.[0];
    };
    const winCtrl = released({ ctrlKey: true });
    const winPlain = released({});
    os.mac = true;
    expect(released({ altKey: true })).toEqual(winCtrl);
    expect(released({ ctrlKey: true })).toEqual(winPlain);
    expect(winCtrl).not.toEqual(winPlain);
  });

  it("leaves presses away from the handle to the grid", () => {
    const { result } = setup();
    expect(result.current.interceptFill(hitAt(0, 0), pointer(10, 10))).toBeNull();
  });

  it("does not submit when cancelled or released on the source corner", () => {
    const { result, runOps } = setup();
    result.current.interceptFill(hitAt(1, 0), pointer(CORNER_X, CORNER_Y))?.cancel();
    result.current
      .interceptFill(hitAt(1, 0), pointer(CORNER_X, CORNER_Y))
      ?.end(hitAt(1, 0), pointer(0, 0));
    expect(runOps).not.toHaveBeenCalled();
  });

  it.each([{ readOnly: true }, { withRunOps: false }, { editing: true }])(
    "is inert when not editable (%o)",
    (options) => {
      const { result } = setup(options);
      expect(result.current.interceptFill(hitAt(1, 0), pointer(CORNER_X, CORNER_Y))).toBeNull();
    },
  );

  it("keeps the selection when the submit fails", async () => {
    const { result, runOps, actions } = setup();
    runOps.mockImplementationOnce(() => Promise.reject(new Error("rejected")));
    result.current
      .interceptFill(hitAt(1, 0), pointer(CORNER_X, CORNER_Y))
      ?.end(hitAt(3, 0), pointer(0, 0));
    await waitFor(() => expect(runOps).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(actions).toHaveLength(0);
  });
});
