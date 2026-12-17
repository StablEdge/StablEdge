/**
 * 大表只读入口的对象层（批 4，0.4.5.x）：对象照常显示，但不接指针、不选中、不画选择框；
 * 可编辑入口点对象仍会 selectObject（对照）。摆位和对象内容另有用例，这里打桩。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { XlsxSheetObject } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "./gridTypes";
import { XlsxCanvasObjectLayer } from "./XlsxCanvasObjectLayer";

vi.mock("../canvas/objectGeometry", () => ({
  placeObjects: (_view: unknown, objects: readonly XlsxSheetObject[]) =>
    objects.map((object) => ({
      object,
      parts: [
        {
          pane: "main",
          clip: { x: 0, y: 0, w: 500, h: 500 },
          box: { x: 10, y: 10, w: 100, h: 50 },
        },
      ],
    })),
}));
vi.mock("./XlsxObjectViews", () => ({
  XlsxObjectView: () => <span data-testid="object-view" />,
}));

const SHEET = "s1";
const OBJECT = {
  id: "xl/drawings/drawing1.xml#2",
  kind: "picture",
  z: 1,
  hidden: false,
  altText: "Logo",
  rotationDeg: 0,
  flipH: false,
  flipV: false,
} as XlsxSheetObject;

function fakeSession() {
  const layout = vi.fn(async () => ({ sheetId: SHEET, objects: [OBJECT] }));
  const session = {
    layout,
    onLayoutInvalidate: () => () => undefined,
    onReopen: () => () => undefined,
  } as unknown as XlsxSessionHandle;
  return { session, layout };
}

function fakeApi() {
  const dispatch = vi.fn();
  const api = {
    onFrame: () => () => undefined,
    // panes 给空：批 3 feat/xlsx-objects-2 的 layerSnapshot 拿窗格框算重渲染签名
    viewport: () => ({ zoom: 1, panes: [] }),
    // 选区里已经有选中的对象：只读入口也不能画选择框
    selection: () => ({ object: { objectId: OBJECT.id } }),
    dispatch,
    requestRepaint: () => undefined,
    scrollPosition: () => ({ left: 0, top: 0 }),
    scrollTo: () => undefined,
  } as unknown as XlsxGridApi;
  return { api, dispatch };
}

async function renderLayer(selectable: boolean) {
  const { session, layout } = fakeSession();
  const { api, dispatch } = fakeApi();
  const renderObjectSelection = vi.fn(() => <span data-testid="selection-frame" />);
  const view = await act(async () =>
    render(
      <XlsxCanvasObjectLayer
        api={api}
        session={session}
        sheetId={SHEET}
        selectable={selectable}
        renderObjectSelection={selectable ? renderObjectSelection : undefined}
      />,
    ),
  );
  return { ...view, layout, dispatch, renderObjectSelection };
}

describe("XlsxCanvasObjectLayer read-only entry", () => {
  it("shows objects without taking pointer input or selection", async () => {
    const { container, dispatch, layout } = await renderLayer(false);
    expect(screen.getByTestId("object-view")).toBeTruthy();
    expect(layout).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".pointer-events-auto")).toBeNull();
    const node = container.querySelector(`[data-xlsx-object-id="${OBJECT.id}"]`);
    expect(node).not.toBeNull();
    fireEvent.pointerDown(node as Element, { button: 0 });
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.queryByTestId("selection-frame")).toBeNull();
  });

  it("editable entry still selects on click (contrast)", async () => {
    const { container, dispatch } = await renderLayer(true);
    const node = container.querySelector(`[data-xlsx-object-id="${OBJECT.id}"]`);
    fireEvent.pointerDown(node as Element, { button: 0 });
    expect(dispatch).toHaveBeenCalledWith({ type: "selectObject", objectId: OBJECT.id });
    expect(screen.getByTestId("selection-frame")).toBeTruthy();
  });
});
