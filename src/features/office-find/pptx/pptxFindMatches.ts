/**
 * PPT 查找的命中清单（纯函数）：逐页先查幻灯片上的文字（文本框、表格），再查备注。
 *
 * 页内顺序按对象在幻灯片 XML 里的文档顺序（与画布由底到顶的绘制顺序一致），表格按行优先
 * 逐格。命中不跨段落：段落之间不拼接，查找词也不可能含换行。
 */
import type {
  PptxModel,
  PptxParagraph,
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

export const PPTX_FIND_AREA = { SLIDE: "slide", NOTES: "notes" } as const;
export type PptxFindArea = (typeof PPTX_FIND_AREA)[keyof typeof PPTX_FIND_AREA];

/** 一页备注的段落文字（只读，从文件里读出来）。 */
export type PptxNotesByPart = ReadonlyMap<string, readonly string[]>;

export interface PptxFindMatch {
  slideIndex: number;
  area: PptxFindArea;
  /**
   * 段落定位：幻灯片上是该段第一个 run 的 id（画布里对应 `data-run-id`，用它找到段落节点），
   * 备注是段落序号。
   */
  paragraphKey: string;
  /** 本段内第几个命中（从 0 起）：画布 DOM 里按同样规则重扫后按序号取。 */
  ordinalInParagraph: number;
  offset: number;
  length: number;
}

export interface PptxFindResult {
  matches: PptxFindMatch[];
  /** 每页（幻灯片 + 备注）的命中数，缩略图角标用。 */
  perSlide: number[];
  /** 每页备注里的命中数（已算在 perSlide 里）。 */
  perSlideNotes: number[];
  /** 扫到 OFFICE_FIND_SCAN_LIMIT 就停了。 */
  truncated: boolean;
}

interface ParagraphSource {
  key: string;
  text: string;
}

interface Ordered {
  order?: number;
}

function byTreeOrder<T extends Ordered>(items: T[]): T[] {
  if (items.some((item) => item.order === undefined)) return items;
  return [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function paragraphSource(paragraph: PptxParagraph): ParagraphSource | null {
  const first = paragraph.runs[0];
  if (!first) return null;
  return { key: first.id, text: paragraphFullText(paragraph) };
}

/** 幻灯片上可查的段落，按页内顺序。 */
export function slideParagraphSources(slide: PptxSlide): ParagraphSource[] {
  const objects: Array<Ordered & { paragraphs: PptxParagraph[] }> = [
    ...slide.shapes.map((shape) => ({ order: shape.order, paragraphs: shape.paragraphs })),
    ...slide.tables.map((table) => ({
      order: table.order,
      paragraphs: table.rows.flatMap((row) =>
        row.filter((cell) => !cell.merged).flatMap((cell) => cell.paragraphs),
      ),
    })),
  ];
  return byTreeOrder(objects).flatMap((object) =>
    object.paragraphs.flatMap((paragraph) => {
      const source = paragraphSource(paragraph);
      return source ? [source] : [];
    }),
  );
}

export function collectPptxFindMatches(
  model: PptxModel,
  notes: PptxNotesByPart,
  query: string,
  options: OfficeFindOptions,
  limit = OFFICE_FIND_SCAN_LIMIT,
): PptxFindResult {
  const needle = normalizeQuery(query, options);
  const perSlide = model.slides.map(() => 0);
  const perSlideNotes = model.slides.map(() => 0);
  const matches: PptxFindMatch[] = [];
  const done = (truncated: boolean): PptxFindResult => ({
    matches,
    perSlide,
    perSlideNotes,
    truncated,
  });
  if (!needle) return done(false);

  const scan = (slideIndex: number, area: PptxFindArea, source: ParagraphSource): boolean => {
    const hay = prepareHaystack(source.text, options);
    const room = limit - matches.length;
    const offsets = findOffsetsInPrepared(hay, needle, options.wholeWord, room + 1);
    offsets.slice(0, room).forEach((offset, ordinalInParagraph) => {
      matches.push({
        slideIndex,
        area,
        paragraphKey: source.key,
        ordinalInParagraph,
        offset,
        length: needle.length,
      });
    });
    const found = Math.min(offsets.length, room);
    perSlide[slideIndex] += found;
    if (area === PPTX_FIND_AREA.NOTES) perSlideNotes[slideIndex] += found;
    return offsets.length > room;
  };

  for (let i = 0; i < model.slides.length; i += 1) {
    const slide = model.slides[i];
    for (const source of slideParagraphSources(slide)) {
      if (scan(i, PPTX_FIND_AREA.SLIDE, source)) return done(true);
    }
    const slideNotes = notes.get(slide.partName) ?? [];
    for (let p = 0; p < slideNotes.length; p += 1) {
      const source = { key: String(p), text: slideNotes[p] };
      if (scan(i, PPTX_FIND_AREA.NOTES, source)) return done(true);
    }
  }
  return done(false);
}

/** 从某页开始往后（含该页）第一个命中的序号；没有就从头算第一个。用于打开查找、改查找词时定位。 */
export function firstMatchFrom(matches: PptxFindMatch[], slideIndex: number): number {
  if (matches.length === 0) return -1;
  const index = matches.findIndex((match) => match.slideIndex >= slideIndex);
  return index < 0 ? 0 : index;
}
