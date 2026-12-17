/**
 * 读屏播报区：活动格（含块未到时等帧）、切表、进出编辑、选中对象都会播，且经防抖。
 * 只断言地址、值、公式、对象替代文本这些和语言无关的片段，不断言界面文案。
 */
import { act, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxBlockCell, XlsxSheetObject } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { BLOCK_PENDING, type XlsxCellRead } from "../data/blockCacheTypes";
import { XlsxCellDraftStore } from "../data/cellDraft";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxGridApi } from "../ui/gridTypes";
import { XLSX_A11Y_ANNOUNCE_DEBOUNCE_MS } from "./constants";
import { XlsxLiveRegion } from "./XlsxLiveRegion";

const OBJECT = { id: "obj-1", kind: "picture", name: "Picture 1", altText: "Logo" };

function selectionAt(row: number, col: number, objectId: string | null = null): XlsxSelection {
  return {
    ranges: [{ r0: row, c0: col, r1: row, c1: col }],
    activeRange: 0,
    active: { row, col },
    anchor: { row, col },
    mode: "cells",
    object: objectId ? { objectId } : null,
  };
}

function setup(read: XlsxCellRead) {
  const frames = new Set<() => void>();
  let current = read;
  const api = {
    cellAt: () => current,
    onFrame: (listener: () => void) => {
      frames.add(listener);
      return () => frames.delete(listener);
    },
  } as unknown as XlsxGridApi;
  const gridApiRef = createRef<XlsxGridApi | null>() as { current: XlsxGridApi | null };
  gridApiRef.current = api;
  const session = {
    layout: vi.fn(async () => ({ objects: [OBJECT as unknown as XlsxSheetObject] })),
  } as unknown as XlsxSessionHandle;
  const draft = new XlsxCellDraftStore();
  const props = { gridApiRef, session, sheetId: "s1", sheetName: "Sales", draft };
  return {
    props,
    draft,
    setRead: (next: XlsxCellRead) => {
      current = next;
    },
    frame: () => {
      for (const listener of [...frames]) listener();
    },
  };
}

const cell = (v: string, f?: string): XlsxBlockCell => ({ c: 0, s: 0, t: "n", v, f });
const region = () => screen.getByRole("status");
/** 让 session.layout 的 then 跑完（几轮微任务），再走完防抖。 */
const MICROTASK_ROUNDS = 3;
const settle = () =>
  act(async () => {
    for (let i = 0; i < MICROTASK_ROUNDS; i += 1) await Promise.resolve();
    vi.advanceTimersByTime(XLSX_A11Y_ANNOUNCE_DEBOUNCE_MS);
  });

beforeAll(async () => {
  await initI18n("en-US");
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("XlsxLiveRegion", () => {
  it("announces the active cell with value and formula, debounced", async () => {
    const { props } = setup(cell("6", "SUM(A1:A3)"));
    const view = render(<XlsxLiveRegion {...props} selection={selectionAt(0, 0)} />);
    view.rerender(<XlsxLiveRegion {...props} selection={selectionAt(3, 1)} />);
    expect(region().textContent).toBe("");
    await settle();
    const text = region().textContent ?? "";
    expect(text).toContain("B4");
    expect(text).toContain("6");
    expect(text).toContain("=SUM(A1:A3)");
    expect(text).not.toContain("A1,");
    expect(region().getAttribute("aria-live")).toBe("polite");
  });

  it("waits for the block before reading a pending cell", async () => {
    const { props, setRead, frame } = setup(BLOCK_PENDING);
    render(<XlsxLiveRegion {...props} selection={selectionAt(1, 2)} />);
    await settle();
    expect(region().textContent).toBe("");
    setRead(cell("42"));
    act(() => frame());
    await settle();
    expect(region().textContent).toContain("C2");
    expect(region().textContent).toContain("42");
  });

  it("announces sheet switches (not the first mount) and edit enter / exit", async () => {
    const { props, draft } = setup(cell("1"));
    const view = render(<XlsxLiveRegion {...props} selection={selectionAt(0, 0)} />);
    await settle();
    expect(region().textContent).not.toContain("Sales");

    view.rerender(
      <XlsxLiveRegion {...props} sheetId="s2" sheetName="Costs" selection={selectionAt(0, 0)} />,
    );
    await settle();
    expect(region().textContent).toContain("Costs");

    act(() => {
      draft.set({
        mode: "enter",
        sheetId: "s2",
        row: 4,
        col: 3,
        text: "",
        original: "",
        from: "cell",
      });
    });
    await settle();
    expect(region().textContent).toContain("D5");
    const editing = region().textContent;
    act(() => draft.setText("typing"));
    await settle();
    expect(region().textContent).toBe(editing);
    act(() => draft.set(null));
    await settle();
    expect(region().textContent).not.toBe(editing);
  });

  it("announces the selected object by alt text instead of the cell", async () => {
    const { props } = setup(cell("cell value"));
    render(<XlsxLiveRegion {...props} selection={selectionAt(0, 0, OBJECT.id)} />);
    await settle();
    expect(region().textContent).toContain("Logo");
    expect(region().textContent).not.toContain("cell value");
  });
});
