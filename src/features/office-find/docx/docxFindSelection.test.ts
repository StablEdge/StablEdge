// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocxSelectionController } from "../../office-docx/selection/docxSelectionTypes";
import { DOCX_RANGE_EDIT_ERROR } from "../../office-docx/selection/docxSelectionTypes";
import { findRangesInElement } from "../officeFindDom";
import { DOCX_FIND_AREA, type DocxDomMatch, type DocxFindArea } from "./docxFindScan";
import {
  docxMatchSelectionRange,
  handOffDocxFindClose,
  type DocxFindSelectionSetter,
} from "./docxFindSelection";

const OPTIONS = { matchCase: false, wholeWord: false };

function mount(): HTMLElement {
  document.body.innerHTML = `
    <div id="editor" data-office-editor="" tabindex="-1">
      <div data-docx-page="">
        <div data-docx-page-chrome=""><p id="h1" data-docx-block-id="h1">head key</p></div>
        <p id="b1" data-docx-block-id="b1"><span data-docx-numbering="">1.</span>abc <span>ke</span>y end</p>
        <p id="b2" data-docx-block-id="b2">del <span data-docx-deleted="">key</span> new key</p>
      </div>
    </div>`;
  return document.getElementById("editor")!;
}

function matchesIn(id: string, area: DocxFindArea): DocxDomMatch[] {
  const paragraph = document.getElementById(id)!;
  return findRangesInElement(paragraph, "key", OPTIONS).map((range) => ({
    kind: "dom" as const,
    pageIndex: 0,
    area,
    y: 0,
    range,
  }));
}

function controller(result: ReturnType<DocxSelectionController["set"]>) {
  return { set: vi.fn(() => result) } satisfies DocxFindSelectionSetter;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("docxMatchSelectionRange", () => {
  it("正文命中换算成最终版偏移（编号不占位，跨 run）", () => {
    mount();
    const [match] = matchesIn("b1", DOCX_FIND_AREA.BODY);
    expect(docxMatchSelectionRange(match)).toEqual({
      start: { paragraphId: "b1", offset: 4 },
      end: { paragraphId: "b1", offset: 7 },
    });
  });

  it("删除字里的命中不设选区；同段删除字之后的命中扣掉删除字", () => {
    mount();
    const [deleted, after] = matchesIn("b2", DOCX_FIND_AREA.BODY);
    expect(docxMatchSelectionRange(deleted)).toBeNull();
    expect(docxMatchSelectionRange(after)).toEqual({
      start: { paragraphId: "b2", offset: 9 },
      end: { paragraphId: "b2", offset: 12 },
    });
  });

  it("页眉页脚、没有命中时不设选区", () => {
    mount();
    const [header] = matchesIn("h1", DOCX_FIND_AREA.HEADER);
    expect(docxMatchSelectionRange(header)).toBeNull();
    expect(docxMatchSelectionRange({ ...header, area: DOCX_FIND_AREA.BODY })).toBeNull();
    expect(docxMatchSelectionRange(null)).toBeNull();
  });
});

describe("handOffDocxFindClose", () => {
  it("能设成选区就交给选区，不再抢焦点", () => {
    const editor = mount();
    const [match] = matchesIn("b1", DOCX_FIND_AREA.BODY);
    const selection = controller(null);
    handOffDocxFindClose(editor, selection, match);
    expect(selection.set).toHaveBeenCalledWith(
      { start: { paragraphId: "b1", offset: 4 }, end: { paragraphId: "b1", offset: 7 } },
      { focus: true },
    );
    expect(document.activeElement).not.toBe(editor);
  });

  it("选区拒绝、命中不在正文或没有选区控制口时，焦点回编辑器", () => {
    const editor = mount();
    const [match] = matchesIn("b1", DOCX_FIND_AREA.BODY);
    handOffDocxFindClose(editor, controller(DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY), match);
    expect(document.activeElement).toBe(editor);

    (document.activeElement as HTMLElement).blur();
    const [header] = matchesIn("h1", DOCX_FIND_AREA.HEADER);
    const selection = controller(null);
    handOffDocxFindClose(editor, selection, header);
    expect(selection.set).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);

    (document.activeElement as HTMLElement).blur();
    handOffDocxFindClose(editor, null, match);
    expect(document.activeElement).toBe(editor);
  });
});
