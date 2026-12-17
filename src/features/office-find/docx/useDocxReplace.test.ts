// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DocxFindReplacing,
  DocxReplaceAllOutcome,
  DocxReplaceOneOutcome,
} from "../../office-docx/model/docxReplaceTypes";
import { DOCX_RANGE_EDIT_ERROR } from "../../office-docx/selection/docxSelectionTypes";
import { findRangesInElement } from "../officeFindDom";
import { DOCX_FIND_AREA, type DocxDomMatch, type DocxFindArea } from "./docxFindScan";
import { skippedTotal, useDocxReplace } from "./useDocxReplace";

const OPTIONS = { matchCase: false, wholeWord: false };
const SETTLED = { query: "key", options: OPTIONS };
const CARET = { paragraphId: "b1", offset: 0 };

function mount() {
  document.body.innerHTML = `
    <div data-docx-page="">
      <div data-docx-page-chrome=""><p id="h1" data-docx-block-id="h1">head key</p></div>
      <p id="b1" data-docx-block-id="b1">abc key end key</p>
      <p id="b2" data-docx-block-id="b2">del <span data-docx-deleted="">key</span> key</p>
    </div>`;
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

function replacingWith(
  one: DocxReplaceOneOutcome | null = { ok: true, caret: CARET },
  all: DocxReplaceAllOutcome | null = { replaced: 0, skipped: {}, truncated: false },
) {
  return {
    replaceOne: vi.fn((...args: Parameters<DocxFindReplacing["replaceOne"]>) => {
      void args;
      return one;
    }),
    replaceAll: vi.fn((...args: Parameters<DocxFindReplacing["replaceAll"]>) => {
      void args;
      return all;
    }),
  } satisfies DocxFindReplacing;
}

function render(replacing: DocxFindReplacing | null, current: DocxDomMatch | null) {
  const onReplacedOne = vi.fn();
  const hook = renderHook(
    ({ match }) =>
      useDocxReplace({
        replacing,
        settled: SETTLED,
        current: match,
        currentIndex: 0,
        hasMatches: true,
        busy: false,
        onReplacedOne,
      }),
    { initialProps: { match: current } },
  );
  return { ...hook, onReplacedOne };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useDocxReplace", () => {
  it("没有替换口时不显示替换", () => {
    const { result } = render(null, null);
    expect(result.current.props).toBeNull();
  });

  it("替换当前：按段落 key + 段内第几个调 replaceOne，并定到下一个", () => {
    mount();
    const body = matchesIn("b1", DOCX_FIND_AREA.BODY);
    const replacing = replacingWith();
    const { result, onReplacedOne } = render(replacing, body[1]);
    expect(result.current.props?.canReplace).toBe(true);
    act(() => result.current.props?.onValueChange("KEY2"));
    act(() => result.current.props?.onReplace());
    expect(replacing.replaceOne).toHaveBeenCalledWith(
      { paragraphId: "b1", ordinalInParagraph: 1 },
      { ...SETTLED, replacement: "KEY2" },
    );
    // 替换词里含查找词：跳过刚换上的那个。
    expect(onReplacedOne).toHaveBeenCalledWith(1);
  });

  it("删除字不算段内序号：删除字后面的命中是段内第 0 个", () => {
    mount();
    const [deleted, after] = matchesIn("b2", DOCX_FIND_AREA.BODY);
    const replacing = replacingWith();
    const { result, rerender } = render(replacing, deleted);
    expect(result.current.props?.canReplace).toBe(false);
    expect(result.current.props?.replaceDisabledReason).toBeTruthy();
    rerender({ match: after });
    act(() => result.current.props?.onReplace());
    expect(replacing.replaceOne.mock.calls[0]?.[0]).toEqual({
      paragraphId: "b2",
      ordinalInParagraph: 0,
    });
  });

  it("页眉里的命中不能替换当前；全部替换交给模型层，提示里带跳过和上限", () => {
    mount();
    const [header] = matchesIn("h1", DOCX_FIND_AREA.HEADER);
    const replacing = replacingWith(null, {
      replaced: 2,
      skipped: { [DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY]: 1, [DOCX_RANGE_EDIT_ERROR.LOCKED]: 2 },
      truncated: true,
    });
    const { result } = render(replacing, header);
    expect(result.current.props?.canReplace).toBe(false);
    act(() => result.current.props?.onReplace());
    expect(replacing.replaceOne).not.toHaveBeenCalled();

    act(() => result.current.props?.onReplaceAll());
    expect(replacing.replaceAll).toHaveBeenCalledWith({ ...SETTLED, replacement: "" });
    expect(result.current.props?.notice).toBeTruthy();
  });

  it("被拒时不定位，给出提示；正在写入（null）时什么都不做", () => {
    mount();
    const [match] = matchesIn("b1", DOCX_FIND_AREA.BODY);
    const rejected = render(
      replacingWith({ ok: false, code: DOCX_RANGE_EDIT_ERROR.LOCKED, blockIds: ["b1"] }),
      match,
    );
    act(() => rejected.result.current.props?.onReplace());
    expect(rejected.onReplacedOne).not.toHaveBeenCalled();
    expect(rejected.result.current.props?.notice).toBeTruthy();

    const writing = render(replacingWith(null), match);
    act(() => writing.result.current.props?.onReplace());
    expect(writing.onReplacedOne).not.toHaveBeenCalled();
    expect(writing.result.current.props?.notice).toBeNull();
  });

  it("跳过处数按拒绝码加总", () => {
    expect(
      skippedTotal({
        replaced: 0,
        skipped: { [DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY]: 3, [DOCX_RANGE_EDIT_ERROR.READ_ONLY]: 1 },
        truncated: false,
      }),
    ).toBe(4);
  });
});
