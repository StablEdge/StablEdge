// @vitest-environment jsdom
/**
 * Word 选区 → 工具栏快照：跨段选区取控制口，段内编辑取原生选中（只认本文档的段落）；
 * 矩形只合并视口内的行；没选区、选区塌缩、整段都在视口外时不给快照。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DocxSelectionEnds } from "../../selection/docxSelectionEngine";
import {
  readDocxSelectionSnapshot,
  sameDocxRange,
  visibleSelectionRect,
} from "../../selection/docxSelectionSnapshot";
import type { DocxRange, DocxSelectionController } from "../../selection/docxSelectionTypes";
import { at, span, THREE } from "../__fixtures__/docxRangeFixtures";

const native = vi.hoisted(() => ({
  host: null as HTMLElement | null,
  ends: null as DocxSelectionEnds | null,
}));

vi.mock("../../selection/docxSelectionEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../selection/docxSelectionEngine")>()),
  activeEditingHost: () => native.host,
  nativeEnds: () => native.ends,
}));

const PAGE_HTML = `
  <div data-docx-page="">
    <p data-docx-block-id="p0">Hello world</p>
    <p data-docx-block-id="p1">middle</p>
    <p data-docx-block-id="p2">tail end</p>
    <p data-docx-block-id="p3">after</p>
  </div>`;

const VIEW = new DOMRect(0, 0, 800, 600);
const LINE = new DOMRect(100, 200, 120, 18);
const CLIPBOARD = { path: "C:/w/a.docx", workspaceRoot: "C:/w", wireIdOf: (key: string) => key };

let lineRects: DOMRect[] = [LINE];
const originalClientRects = Range.prototype.getClientRects;

function mount(): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = PAGE_HTML;
  document.body.appendChild(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(VIEW);
  return root;
}

function controllerOf(range: DocxRange | null): DocxSelectionController {
  return { get: () => range } as unknown as DocxSelectionController;
}

function paragraph(root: HTMLElement, id: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-docx-block-id="${id}"]`)!;
}

/** 在段落文字里原生选中 [from, to)，同时让引擎报告这一段正在编辑。 */
function selectNative(host: HTMLElement, from: number, to: number) {
  const text = host.firstChild!;
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  native.host = host;
  native.ends = {
    anchor: at(host.dataset.docxBlockId!, from),
    focus: at(host.dataset.docxBlockId!, to),
  };
}

beforeEach(() => {
  lineRects = [LINE];
  Range.prototype.getClientRects = function () {
    return lineRects as unknown as DOMRectList;
  };
});

afterEach(() => {
  Range.prototype.getClientRects = originalClientRects;
  window.getSelection()?.removeAllRanges();
  native.host = null;
  native.ends = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("readDocxSelectionSnapshot", () => {
  it("cross-paragraph: range from the controller, text and reference from the model", () => {
    const root = mount();
    const range = span(["p0", 6], ["p2", 4]);
    const snap = readDocxSelectionSnapshot({
      controller: controllerOf(range),
      model: THREE,
      root,
      clipboard: CLIPBOARD,
    });

    expect(snap).not.toBeNull();
    expect(snap!.anchor).toEqual(range);
    expect(snap!.text).toContain("world");
    expect(snap!.text).toContain("middle");
    expect(snap!.text).toContain("tail");
    expect(snap!.text).not.toContain("end");
    expect(snap!.rect).toEqual({ top: 200, bottom: 218, left: 100, right: 220 });
    expect(snap!.ref).toEqual(
      expect.objectContaining({
        kind: "docx",
        locator: expect.objectContaining({ kind: "docx", startBlock: 1, endBlock: 3 }),
      }),
    );
  });

  it("in-paragraph: native selection inside this document's paragraph", () => {
    const root = mount();
    selectNative(paragraph(root, "p1"), 1, 4);
    const snap = readDocxSelectionSnapshot({
      controller: controllerOf(null),
      model: THREE,
      root,
      clipboard: CLIPBOARD,
    });

    expect(snap).not.toBeNull();
    expect(snap!.anchor).toEqual(span(["p1", 1], ["p1", 4]));
    expect(snap!.text).toBe("idd");
    expect(snap!.ref).toEqual(
      expect.objectContaining({
        locator: expect.objectContaining({ startBlock: 2, endBlock: 2 }),
      }),
    );
  });

  it("ignores a native selection in another document's paragraph", () => {
    const root = mount();
    const other = mount();
    selectNative(paragraph(other, "p1"), 1, 4);

    expect(
      readDocxSelectionSnapshot({
        controller: controllerOf(null),
        model: THREE,
        root,
        clipboard: CLIPBOARD,
      }),
    ).toBeNull();
  });

  it("no snapshot for a collapsed selection", () => {
    const root = mount();
    const caret = span(["p1", 2], ["p1", 2]);
    selectNative(paragraph(root, "p1"), 2, 2);

    expect(
      readDocxSelectionSnapshot({
        controller: controllerOf(caret),
        model: THREE,
        root,
        clipboard: CLIPBOARD,
      }),
    ).toBeNull();
  });

  it("no snapshot when every selected line is scrolled out of view", () => {
    const root = mount();
    lineRects = [new DOMRect(100, 900, 120, 18)];

    expect(
      readDocxSelectionSnapshot({
        controller: controllerOf(span(["p0", 6], ["p2", 4])),
        model: THREE,
        root,
        clipboard: CLIPBOARD,
      }),
    ).toBeNull();
  });
});

describe("visibleSelectionRect", () => {
  it("merges only the lines inside the view", () => {
    const range = document.createRange();
    lineRects = [
      new DOMRect(50, -40, 100, 18),
      new DOMRect(60, 100, 300, 18),
      new DOMRect(40, 120, 200, 18),
      new DOMRect(40, 700, 200, 18),
    ];
    expect(visibleSelectionRect([range], VIEW)).toEqual({
      top: 100,
      bottom: 138,
      left: 40,
      right: 360,
    });
  });

  it("skips empty line boxes", () => {
    lineRects = [new DOMRect(10, 10, 0, 0)];
    expect(visibleSelectionRect([document.createRange()], VIEW)).toBeNull();
  });
});

describe("sameDocxRange", () => {
  it("compares both ends", () => {
    expect(sameDocxRange(span(["p0", 1], ["p1", 2]), span(["p0", 1], ["p1", 2]))).toBe(true);
    expect(sameDocxRange(span(["p0", 1], ["p1", 2]), span(["p0", 1], ["p1", 3]))).toBe(false);
  });
});
