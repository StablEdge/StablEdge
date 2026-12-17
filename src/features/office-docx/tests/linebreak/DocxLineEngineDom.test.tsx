import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxBlock, DocxRun } from "../../../../generated/commands";
import { setDocxLineMeasurer, type LbMeasureRequest } from "../../linebreak/charMeasure";
import { DocxLayoutSettingsContext } from "../../linebreak/layoutSettings";
import { setDocxLineEngineEnabled } from "../../linebreak/paragraphLines";
import { readEditableText } from "../../ui/docxEditableText";
import { renderLaidOutText, withEngineLineBreaksHidden } from "../../ui/docxLineText";
import { DocxParagraphBlock } from "../../ui/DocxParagraphBlock";
import { commentTargetOfSelection } from "../../ui/review/docxSelectionTarget";

type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;

// 12pt = 16px；全角 1em、ASCII 0.5em。内容区 4 个字宽。
const EM = 16;
const WIDTH = 4 * EM;
const ASCII_RE = /^[\x20-\x7e]$/;
const fakeMeasurer = (requests: readonly LbMeasureRequest[]) =>
  requests.map((r) => (ASCII_RE.test(r.ch) ? 0.5 : 1) * r.font.sizePx);

function run(id: string, text: string, extra: object = {}): DocxRun {
  const style = {
    bold: false,
    italic: false,
    underline: false,
    fontFamily: "宋体",
    latinFontFamily: "Arial",
    color: "000000",
    sizeHalfPt: 24,
  };
  return { id, text, style, ...extra } as DocxRun;
}

function paragraph(runs: DocxRun[], align = "both"): Paragraph {
  return {
    kind: "paragraph",
    id: "p-1",
    text: runs.map((r) => r.text).join(""),
    runs,
    style: {
      align,
      marginTopTwips: null,
      marginBottomTwips: null,
      lineTwips: null,
      lineRule: null,
      leftIndentTwips: null,
      rightIndentTwips: null,
      firstLineIndentTwips: null,
    },
  } as Paragraph;
}

const BLOCK = paragraph([run("r-1", "一二三四，"), run("r-2", "五六AB七八九十")]);

function renderBlock(block: Paragraph, containerWidthPx: number | null = WIDTH) {
  const view = render(
    <div data-docx-page="">
      <DocxParagraphBlock
        block={block}
        editable={false}
        defaultFontFamily="宋体"
        grid={null}
        containerWidthPx={containerWidthPx}
        onEditStart={() => {}}
        onEditEnd={() => {}}
        onParagraphChange={() => {}}
        blockIndex={1}
      />
    </div>,
  );
  return { ...view, p: view.container.querySelector("p")! };
}

/** 选中段落里最终版第 start..end 个字（按文本节点逐字数，跳过 br）。 */
function selectChars(root: HTMLElement, start: number, end: number): Selection {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (start >= seen && start < seen + length) range.setStart(node, start - seen);
    if (end > seen && end <= seen + length) range.setEnd(node, end - seen);
    seen += length;
  }
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

beforeEach(() => setDocxLineMeasurer(fakeMeasurer));
afterEach(() => {
  setDocxLineMeasurer(null);
  setDocxLineEngineEnabled(null);
});

describe("自算断行的 DOM", () => {
  it("引擎段落：行间插引擎换行、标出行数，悬挂标点带负 margin", () => {
    const { p } = renderBlock(BLOCK);
    expect(p).toHaveAttribute("data-docx-line-engine", "on");
    expect(p).toHaveAttribute("data-docx-lines", "3");
    expect(p).toHaveStyle({ whiteSpace: "pre", textAlign: "left" });
    expect(p.querySelectorAll("br[data-docx-line-break]")).toHaveLength(2);
    const hang = p.querySelector<HTMLElement>("[data-docx-hang]")!;
    expect(hang.textContent).toBe("，");
    expect(hang.style.marginRight).toBe(`-${EM}px`);
    // run 结构保留：两个 run 各自的 span 仍在，字体分段（Arial）仍在。
    expect(p.querySelector('[style*="Arial"]')?.textContent).toBe("AB");
  });

  it("读回文字与旧 DOM 一致（引擎换行不读成 \\n，普通 br 照旧）", () => {
    const engine = renderBlock(BLOCK);
    setDocxLineEngineEnabled(false);
    const legacy = renderBlock(BLOCK);
    expect(readEditableText(engine.p)).toBe(BLOCK.text);
    expect(readEditableText(legacy.p)).toBe(BLOCK.text);
    const root = document.createElement("p");
    root.innerHTML = '甲<br data-docx-line-break="">乙<br>丙';
    expect(readEditableText(root)).toBe("甲乙\n丙");
  });

  it("选区 → 批注偏移在新旧 DOM 下一致", () => {
    const engine = renderBlock(BLOCK);
    const fromEngine = commentTargetOfSelection(selectChars(engine.p, 3, 9));
    engine.unmount();
    setDocxLineEngineEnabled(false);
    const legacy = renderBlock(BLOCK);
    const fromLegacy = commentTargetOfSelection(selectChars(legacy.p, 3, 9));
    expect(fromEngine).toEqual({ paragraphId: "p-1", start: 3, end: 9, quote: "四，五六AB" });
    expect(fromLegacy).toEqual(fromEngine);
  });

  it("开关关闭或没有内容区宽度：与引入引擎前的 DOM 逐字一致", () => {
    const noWidth = renderBlock(BLOCK, null).container.innerHTML;
    setDocxLineEngineEnabled(false);
    const disabled = renderBlock(BLOCK).container.innerHTML;
    expect(disabled).toBe(noWidth);
    expect(disabled).not.toContain("data-docx-line");
    expect(disabled).toContain("white-space: pre-wrap");
  });

  it("不支持的特性逐段退回并标出原因", () => {
    const { p } = renderBlock(paragraph([run("r-1", "一\u0627")]));
    expect(p).toHaveAttribute("data-docx-line-engine", "off:complex-script");
    expect(p.querySelector("br[data-docx-line-break]")).toBeNull();
    expect(p).toHaveStyle({ whiteSpace: "pre-wrap" });
  });

  it("同时打开的两份文档各用各的 settings（compat15 左对齐不悬挂、compat14 悬挂）", () => {
    const block = paragraph([run("r-1", "一二三四，五")], "left");
    const blockProps = {
      block,
      editable: false,
      defaultFontFamily: "宋体",
      grid: null,
      containerWidthPx: WIDTH,
      onEditStart: () => {},
      onEditEnd: () => {},
      onParagraphChange: () => {},
      blockIndex: 1,
    };
    const view = render(
      <>
        <DocxLayoutSettingsContext.Provider value={{ compatMode: 15 }}>
          <div data-doc="a">
            <DocxParagraphBlock {...blockProps} />
          </div>
        </DocxLayoutSettingsContext.Provider>
        <DocxLayoutSettingsContext.Provider value={{ compatMode: 14 }}>
          <div data-doc="b">
            <DocxParagraphBlock {...blockProps} />
          </div>
        </DocxLayoutSettingsContext.Provider>
      </>,
    );
    const hangOf = (doc: string) =>
      view.container.querySelector(`[data-doc="${doc}"] [data-docx-hang]`)?.textContent ?? null;
    expect(hangOf("a")).toBeNull();
    expect(hangOf("b")).toBe("，");
  });

  it("复制取文字时临时隐藏引擎换行，取完恢复", () => {
    const { p } = renderBlock(BLOCK);
    const breaks = Array.from(p.querySelectorAll<HTMLElement>("br[data-docx-line-break]"));
    const during = withEngineLineBreaksHidden(p, () => breaks.map((br) => br.style.display));
    expect(during).toEqual(["none", "none"]);
    expect(breaks.map((br) => br.style.display)).toEqual(["", ""]);
  });
});

describe("制表符与文字换行的引擎 DOM", () => {
  // 内容区 4 字宽，缺省制表位 720 twips = 48px：「甲」16 → tab 宽 32。
  const TABBED = paragraph([run("r-1", "甲\t乙丙"), run("r-2", "丁\n戊\n")], "left");

  it("tab 是定宽占位 span（宽 = 到停靠点的距离），段末换行后补引擎换行", () => {
    const { p } = renderBlock(TABBED);
    expect(p).toHaveAttribute("data-docx-line-engine", "on");
    const tab = p.querySelector<HTMLElement>("[data-docx-tab]")!;
    expect(tab.style.width).toBe("32px");
    expect(tab).toHaveAttribute("contenteditable", "false");
    // 「甲 tab 乙」= 64 放满，「丙」前插引擎换行；「戊\n」后补一个。
    expect(p.querySelectorAll("br[data-docx-line-break]")).toHaveLength(2);
    expect(p).toHaveAttribute("data-docx-lines", "3");
    expect(p.innerHTML).toContain('戊\n<br data-docx-line-break="">');
  });

  it("读回、复制、选区 → 批注偏移与旧 DOM 一致", () => {
    const engine = renderBlock(TABBED);
    expect(readEditableText(engine.p)).toBe(TABBED.text);
    const copied = withEngineLineBreaksHidden(engine.p, () => readEditableText(engine.p));
    expect(copied).toBe(TABBED.text);
    // 文本节点里不含 tab（占位 span）：选「乙丙丁」= 文本节点第 1..4 个字。
    const fromEngine = commentTargetOfSelection(selectChars(engine.p, 1, 4));
    engine.unmount();
    setDocxLineEngineEnabled(false);
    const legacy = renderBlock(TABBED);
    const fromLegacy = commentTargetOfSelection(selectChars(legacy.p, 1, 4));
    expect(fromEngine).toEqual({ paragraphId: "p-1", start: 2, end: 5, quote: "乙丙丁" });
    expect(fromLegacy).toEqual(fromEngine);
    expect(readEditableText(legacy.p)).toBe(TABBED.text);
  });

  it("前导符画成底边线，不插字符", () => {
    const dotted = paragraph([run("r-1", "甲\t1")], "left");
    dotted.style = {
      ...dotted.style,
      tabs: [{ kind: "right", posTwips: 960, leader: "dot" }],
    } as Paragraph["style"];
    const { p } = renderBlock(dotted);
    const tab = p.querySelector<HTMLElement>("[data-docx-tab]")!;
    // 右对齐停靠点 64px，「1」宽 8 → tab 宽 40。
    expect(tab.style.width).toBe("40px");
    expect(tab.style.borderBottom).toContain("dotted");
    expect(tab.textContent).toBe("");
  });
});

describe("renderLaidOutText", () => {
  it("同一增量的相邻字合成一个 span，零增量直接出文字", () => {
    const zero = { extra: 0, hang: 0, br: false };
    const wide = { extra: 2, hang: 0, br: false };
    const view = render(
      <p>{renderLaidOutText("甲乙丙丁", [wide, wide, zero, { ...zero, br: true }])}</p>,
    );
    const p = view.container.querySelector("p")!;
    expect(p.innerHTML).toBe(
      '<span style="letter-spacing: 2px;">甲乙</span>丙<br data-docx-line-break="">丁',
    );
  });

  it("字符缩放的字按行装进横向缩放的盒子：换行在盒子外，margin 找补缩放后的宽度，清掉首行缩进（y50）", () => {
    const half = { extra: 0, hang: 0, br: false, scale: 0.5, advance: 8 };
    const plain = { extra: 0, hang: 0, br: false };
    const view = render(
      <p>{renderLaidOutText("甲乙丙丁", [half, half, { ...half, br: true }, plain])}</p>,
    );
    const p = view.container.querySelector("p")!;
    const boxes = Array.from(p.querySelectorAll<HTMLElement>("[data-docx-char-scale]"));
    expect(boxes.map((box) => box.textContent)).toEqual(["甲乙", "丙"]);
    expect(boxes[0]!.style.transform).toBe("scaleX(0.5)");
    // 两个字缩放后共 16px，盒子排版宽度是缩放前的 32px：margin-right 退回 16px。
    expect(boxes[0]!.style.marginRight).toBe("-16px");
    expect(boxes[0]!.style.textIndent).toBe("0px");
    expect(boxes[0]!.querySelector("br")).toBeNull();
    expect(boxes[0]!.nextElementSibling?.tagName).toBe("BR");
    expect(p.textContent).toBe("甲乙丙丁");
  });
});
