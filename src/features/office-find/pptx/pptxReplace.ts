/**
 * PPT 替换（纯函数，不碰 React）：在给定的模型上重新数命中再替换，不依赖防抖后的旧命中清单，
 * 所以连着按也不会换错位置。只改幻灯片上的文字（文本框、表格），备注只读。
 *
 * - 跨格式的命中（一个词分在几个 run 里）：替换文字放进第一个被覆盖的 run，沿用它的样式；
 *   后面被覆盖的 run 只删字，删空了就去掉（段落至少留一个 run）。
 * - 段内强制换行（a:br）不会被覆盖：查找词不含换行。
 * - 没有任何改动时原样返回同一个对象（history.edit 据此不记步）。
 */
import type {
  PptxModel,
  PptxParagraph,
  PptxRun,
  PptxSlide,
} from "../../../components/editor/office/pptx/model/pptxModel";
import { paragraphFullText } from "../../../components/editor/office/pptx/model/pptxModelSelectors";
import { OFFICE_FIND_SCAN_LIMIT } from "../constants";
import {
  findOffsetsInPrepared,
  normalizeQuery,
  prepareHaystack,
  type OfficeFindOptions,
} from "../officeFindMatch";

export interface PptxReplaceSpan {
  offset: number;
  length: number;
}

/** 要替换的那一个命中（与 PptxFindMatch 的定位字段同义）。 */
export interface PptxReplaceTarget {
  slideIndex: number;
  paragraphKey: string;
  ordinalInParagraph: number;
}

interface PptxReplaceQuery {
  query: string;
  options: OfficeFindOptions;
  replacement: string;
}

function paragraphOffsets(
  paragraph: PptxParagraph,
  needle: string,
  options: OfficeFindOptions,
  limit: number,
): number[] {
  const hay = prepareHaystack(paragraphFullText(paragraph), options);
  return findOffsetsInPrepared(hay, needle, options.wholeWord, limit);
}

function replaceSpanInRuns(runs: PptxRun[], span: PptxReplaceSpan, replacement: string): boolean {
  const start = span.offset;
  const end = span.offset + span.length;
  let runStart = 0;
  const covered: Array<{ index: number; runStart: number }> = [];
  runs.forEach((run, index) => {
    const runEnd = runStart + run.text.length;
    if (runEnd > start && runStart < end) covered.push({ index, runStart });
    runStart = runEnd;
  });
  if (covered.length === 0 || covered.some(({ index }) => runs[index].isBreak)) return false;
  covered.forEach(({ index, runStart: at }, order) => {
    const text = runs[index].text;
    const head = order === 0 ? text.slice(0, start - at) + replacement : "";
    const tail = end < at + text.length ? text.slice(end - at) : "";
    runs[index] = { ...runs[index], text: head + tail };
  });
  return true;
}

/** 把段落里的若干命中换成 replacement（命中互不重叠，偏移按原文）。 */
export function replaceParagraphSpans(
  paragraph: PptxParagraph,
  spans: readonly PptxReplaceSpan[],
  replacement: string,
): PptxParagraph {
  if (spans.length === 0) return paragraph;
  const runs = [...paragraph.runs];
  const touched = new Set<string>();
  // 从后往前换：前面命中的偏移不受影响。
  for (const span of [...spans].sort((a, b) => b.offset - a.offset)) {
    const before = runs.map((run) => run.text);
    if (!replaceSpanInRuns(runs, span, replacement)) continue;
    runs.forEach((run, index) => {
      if (run.text !== before[index]) touched.add(run.id);
    });
  }
  if (touched.size === 0) return paragraph;
  const kept = runs.filter((run) => run.text !== "" || !touched.has(run.id));
  const first = runs[0];
  return { ...paragraph, runs: kept.length > 0 ? kept : [{ ...first, text: "" }] };
}

/** 逐段改写一页上可查的段落（与查找同范围：文本框、表格里未合并的单元格）；没变返回原对象。 */
function mapSlideParagraphs(
  slide: PptxSlide,
  change: (paragraph: PptxParagraph) => PptxParagraph,
): PptxSlide {
  let changed = false;
  const mapList = (paragraphs: PptxParagraph[]) => {
    let listChanged = false;
    const next = paragraphs.map((paragraph) => {
      const result = change(paragraph);
      if (result !== paragraph) listChanged = true;
      return result;
    });
    if (!listChanged) return paragraphs;
    changed = true;
    return next;
  };
  const shapes = slide.shapes.map((shape) => {
    const paragraphs = mapList(shape.paragraphs);
    return paragraphs === shape.paragraphs ? shape : { ...shape, paragraphs };
  });
  const tables = slide.tables.map((table) => {
    let tableChanged = false;
    const rows = table.rows.map((row) =>
      row.map((cell) => {
        if (cell.merged) return cell;
        const paragraphs = mapList(cell.paragraphs);
        if (paragraphs === cell.paragraphs) return cell;
        tableChanged = true;
        return { ...cell, paragraphs };
      }),
    );
    return tableChanged ? { ...table, rows } : table;
  });
  return changed ? { ...slide, shapes, tables } : slide;
}

function withSlides(model: PptxModel, slides: PptxSlide[]): PptxModel {
  return slides.every((slide, index) => slide === model.slides[index])
    ? model
    : { ...model, slides };
}

/** 替换一个命中：按段落 key 找到段落，在当前文字里重新数到第 ordinal 个再换。 */
export function replacePptxMatch(
  model: PptxModel,
  target: PptxReplaceTarget,
  { query, options, replacement }: PptxReplaceQuery,
): PptxModel {
  const needle = normalizeQuery(query, options);
  if (!needle) return model;
  let done = false;
  const slides = model.slides.map((slide, slideIndex) =>
    slideIndex !== target.slideIndex
      ? slide
      : mapSlideParagraphs(slide, (paragraph) => {
          if (done || paragraph.runs[0]?.id !== target.paragraphKey) return paragraph;
          done = true;
          const offset = paragraphOffsets(
            paragraph,
            needle,
            options,
            target.ordinalInParagraph + 1,
          )[target.ordinalInParagraph];
          if (offset === undefined) return paragraph;
          return replaceParagraphSpans(paragraph, [{ offset, length: needle.length }], replacement);
        }),
  );
  return withSlides(model, slides);
}

/** 全部替换（幻灯片上的文字；备注不动）。count 是实际换掉的处数。 */
export function replaceAllPptxMatches(
  model: PptxModel,
  { query, options, replacement }: PptxReplaceQuery,
  limit = OFFICE_FIND_SCAN_LIMIT,
): { model: PptxModel; count: number } {
  const needle = normalizeQuery(query, options);
  if (!needle) return { model, count: 0 };
  let count = 0;
  const slides = model.slides.map((slide) =>
    mapSlideParagraphs(slide, (paragraph) => {
      const room = limit - count;
      if (room <= 0) return paragraph;
      const offsets = paragraphOffsets(paragraph, needle, options, room);
      if (offsets.length === 0) return paragraph;
      const next = replaceParagraphSpans(
        paragraph,
        offsets.map((offset) => ({ offset, length: needle.length })),
        replacement,
      );
      if (next !== paragraph) count += offsets.length;
      return next;
    }),
  );
  return { model: withSlides(model, slides), count };
}
