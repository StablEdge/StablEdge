import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));

import type { XlsxSheetObject } from "../../../generated/commands";
import { initialSelection } from "../interaction/selectionModel";
import type { XlsxSelectionAction } from "../interaction/selectionTypes";
import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxAxisLike } from "./objectAnchor";
import type { XlsxRunOps } from "./gridBridge";
import { XlsxObjectSelection } from "./XlsxObjectSelection";

const uniform = (size: number): XlsxAxisLike => ({
  start: (i) => i * size,
  size: () => size,
  indexAt: (px) => Math.floor(px / size),
});

const picture = {
  id: "7",
  kind: "picture",
  name: "Logo",
  altText: null,
  anchor: {
    type: "absolute",
    editAs: null,
    from: null,
    to: null,
    ext: { cx: 64 * 9525, cy: 32 * 9525 },
    pos: { x: 64 * 9525, y: 20 * 9525 },
  },
} as unknown as XlsxSheetObject;

function setup(withEdit = true, withAxes = true) {
  const actions: XlsxSelectionAction[] = [];
  const api = {
    sheetId: "s1",
    selection: () => ({ ...initialSelection(), object: { objectId: "7" } }),
    dispatch: (a: XlsxSelectionAction) => actions.push(a),
  } as unknown as XlsxGridApi;
  const runOps = vi.fn<XlsxRunOps>(() => Promise.resolve());
  const axes = withAxes ? { cols: uniform(64), rows: uniform(20) } : null;
  const edit = withEdit ? { axes, runOps } : null;
  const view = render(
    <XlsxObjectSelection
      object={picture}
      rect={{ x: 10, y: 10, w: 64, h: 32 }}
      api={api}
      zoom={1}
      edit={edit}
    />,
  );
  const frame = view.container.querySelector<HTMLElement>("[data-xlsx-object-selection]");
  if (!frame) throw new Error("frame not rendered");
  return { frame, view, actions, runOps };
}

beforeAll(() => {
  Element.prototype.setPointerCapture ??= () => undefined;
});

describe("XlsxObjectSelection", () => {
  it("draws 8 handles when editable and none when read-only", () => {
    expect(setup().view.container.querySelectorAll("[data-xlsx-object-handle]")).toHaveLength(8);
    expect(setup(false).view.container.querySelectorAll("[data-xlsx-object-handle]")).toHaveLength(
      0,
    );
  });

  it("sends one move op on release, none for a click", () => {
    const { frame, runOps } = setup();
    fireEvent.pointerDown(frame, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 1, clientY: 1, pointerId: 1 });
    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect(runOps).not.toHaveBeenCalled();
    fireEvent.pointerDown(frame, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 10, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 20, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect(runOps).toHaveBeenCalledTimes(1);
    expect(runOps.mock.calls[0][0]).toEqual([
      {
        kind: "xlsx_move_object",
        sheet_id: "s1",
        object_id: "7",
        anchor: { ...picture.anchor, pos: { x: 84 * 9525, y: 20 * 9525 } },
      },
    ]);
  });

  it("without the grid layout: no handles, no move, delete still works", () => {
    const { frame, view, runOps } = setup(true, false);
    expect(view.container.querySelectorAll("[data-xlsx-object-handle]")).toHaveLength(0);
    fireEvent.pointerDown(frame, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 30, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(frame, { pointerId: 1 });
    fireEvent.keyDown(frame, { key: "ArrowRight" });
    expect(runOps).not.toHaveBeenCalled();
    fireEvent.keyDown(frame, { key: "Delete" });
    expect(runOps).toHaveBeenCalledTimes(1);
  });

  it("deletes with Delete and deselects with Esc", async () => {
    const { frame, runOps, actions } = setup();
    fireEvent.keyDown(frame, { key: "Delete" });
    expect(runOps.mock.calls[0][0]).toEqual([
      { kind: "xlsx_delete_object", sheet_id: "s1", object_id: "7" },
    ]);
    await Promise.resolve();
    fireEvent.keyDown(frame, { key: "Escape" });
    expect(actions.filter((a) => a.type === "set")).toHaveLength(2);
    expect(actions.every((a) => a.type === "set" && a.selection.object === null)).toBe(true);
  });

  describe("删除键提示（macOS 写 ⌫）", () => {
    afterEach(() => {
      os.mac = false;
    });

    it("Windows 仍用原词条", () => {
      const label = (frame: HTMLElement) => frame.getAttribute("aria-label") ?? "";
      expect(label(setup().frame)).not.toMatch(/⌫|frameMac/);
      expect(label(setup(true, false).frame)).not.toMatch(/⌫|DeleteOnlyMac/);
    });

    it("macOS 换 *Mac 词条，Backspace 同样删除", () => {
      os.mac = true;
      const label = (frame: HTMLElement) => frame.getAttribute("aria-label") ?? "";
      expect(label(setup().frame)).toMatch(/⌫|frameMac/);
      const { frame, runOps } = setup(true, false);
      expect(label(frame)).toMatch(/⌫|frameDeleteOnlyMac/);
      fireEvent.keyDown(frame, { key: "Backspace" });
      expect(runOps).toHaveBeenCalledTimes(1);
    });
  });
});
