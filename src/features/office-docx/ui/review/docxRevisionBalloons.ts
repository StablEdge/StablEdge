import type {
  DocxBlock,
  DocxFormatChange,
  DocxRun,
  DocxRunRevision,
} from "../../../../generated/commands";
import { runDeletionOf, type DocxParagraphModel } from "./docxReviewModel";
import { balloonAnchorSourceOf } from "./docxReviewVisibility";

/**
 * 批注栏里的修订气泡（WPS「在批注框中显示修订内容」，带标记视图的默认样子）：
 * 正文按最终状态排，被删 / 移出的文字和格式修订列在右侧气泡里，用连线指回正文里的位置。
 *
 * 一个气泡收哪些删除（WPS 实测，样例 j2_rev_paragraphs、j5_mark_join、j6_cellmark_rows、v_*）：
 * 同一作者、中间没有留在最终状态里的文字、也没有留下来的段落标记的连续删除并成一个，
 * 段落之间换行；只删了段落标记的也出一个（没有文字）。
 */

export const DOCX_BALLOON_KIND = {
  DELETION: "del",
  MOVE_FROM: "moveFrom",
  FORMAT: "format",
} as const;
export type DocxBalloonKind = (typeof DOCX_BALLOON_KIND)[keyof typeof DOCX_BALLOON_KIND];

export interface DocxRevisionBalloon {
  id: string;
  kind: DocxBalloonKind;
  author: string | undefined;
  /** 被删 / 移出的原文（段落之间换行）；格式修订为空串。 */
  text: string;
  /** 格式修订改了哪些属性：文案 key（office.docx.review.formatProperty.*），去重、按出现顺序。 */
  properties: string[];
  /** 能在气泡上接受 / 拒绝的那条修订（第一段被删文字的 w:id）；只删段落标记、格式修订时为 null。 */
  revisionId: string | null;
  /** revisionId 那段文字所在的段落（w:id 个别生成器会重复，接受 / 拒绝时按段落收窄）。 */
  paragraphId: string | null;
}

export interface DocxRevisionBalloons {
  list: DocxRevisionBalloon[];
  /** 正文里给气泡定位的对象（原模型的 run；段落标记是那一段）→ 气泡 id，多个时空格分隔。 */
  anchorIds: WeakMap<object, string>;
}

export const EMPTY_REVISION_BALLOONS: DocxRevisionBalloons = {
  list: [],
  anchorIds: new WeakMap(),
};

const BOLD = "office.docx.review.formatProperty.bold";
const ITALIC = "office.docx.review.formatProperty.italic";
const STRIKE = "office.docx.review.formatProperty.strike";
const SIZE = "office.docx.review.formatProperty.size";
const STYLE = "office.docx.review.formatProperty.style";
/** OOXML 属性名 → 文案 key；不在表里的属性不列（气泡只有标题）。 */
const FORMAT_PROPERTY_LABEL: Readonly<Record<string, string>> = {
  b: BOLD,
  bCs: BOLD,
  i: ITALIC,
  iCs: ITALIC,
  u: "office.docx.review.formatProperty.underline",
  strike: STRIKE,
  dstrike: STRIKE,
  sz: SIZE,
  szCs: SIZE,
  rFonts: "office.docx.review.formatProperty.font",
  color: "office.docx.review.formatProperty.color",
  highlight: "office.docx.review.formatProperty.highlight",
  shd: "office.docx.review.formatProperty.shading",
  vertAlign: "office.docx.review.formatProperty.vertAlign",
  lang: "office.docx.review.formatProperty.language",
  rStyle: STYLE,
  pStyle: STYLE,
  jc: "office.docx.review.formatProperty.align",
  ind: "office.docx.review.formatProperty.indent",
  spacing: "office.docx.review.formatProperty.spacing",
  numPr: "office.docx.review.formatProperty.numbering",
};

function formatLabels(change: DocxFormatChange): string[] {
  const labels: string[] = [];
  for (const item of change.changes ?? []) {
    const label = FORMAT_PROPERTY_LABEL[item.property];
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

function forEachParagraphDeep(
  blocks: readonly DocxBlock[],
  visit: (paragraph: DocxParagraphModel) => void,
): void {
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      visit(block);
      continue;
    }
    for (const row of block.rows) {
      for (const cell of row.cells) {
        forEachParagraphDeep(cell.blocks ?? cell.paragraphs ?? [], visit);
      }
    }
  }
}

interface Draft extends DocxRevisionBalloon {
  /** 能给它定位的对象，按文档顺序；取第一个真排进了正文的。 */
  candidates: object[];
  /** 建气泡时后面第一段留在正文里的文字的序号：候选都没排进正文（整行不在了）时退到那里。 */
  nextText: number;
}

function deletionKind(revision: DocxRunRevision): DocxBalloonKind {
  return revision.kind === "moveFrom" ? DOCX_BALLOON_KIND.MOVE_FROM : DOCX_BALLOON_KIND.DELETION;
}

/**
 * sourceBlocks：原模型；viewBlocks：气泡模式下正文实际排的块（blocksForView(…, FINAL, true)）。
 * 两边要是同一批 run 对象（定位按对象认，不按 id：run id 只在段内唯一，w:id 个别生成器会重复）。
 */
export function buildRevisionBalloons(
  sourceBlocks: readonly DocxBlock[],
  viewBlocks: readonly DocxBlock[],
): DocxRevisionBalloons {
  const rendered = new Set<object>();
  forEachParagraphDeep(viewBlocks, (paragraph) => {
    for (const run of paragraph.runs) rendered.add(balloonAnchorSourceOf(run));
  });

  const drafts: Draft[] = [];
  const textRuns: DocxRun[] = [];
  const start = (kind: DocxBalloonKind, author: string | undefined): Draft => {
    const draft: Draft = {
      id: `rb${drafts.length}`,
      kind,
      author,
      text: "",
      properties: [],
      revisionId: null,
      paragraphId: null,
      candidates: [],
      nextText: textRuns.length,
    };
    drafts.push(draft);
    return draft;
  };
  /** 还能往里并的删除气泡；遇到留在最终状态里的文字或段落标记就断开。 */
  let open: Draft | null = null;
  const deletionDraft = (revision: DocxRunRevision): Draft => {
    const kind = deletionKind(revision);
    if (!open || open.kind !== kind || open.author !== revision.author) {
      open = start(kind, revision.author);
    }
    return open;
  };

  forEachParagraphDeep(sourceBlocks, (paragraph) => {
    const mark = paragraph.markRevision;
    const markDeleted = !!mark && (mark.kind === "del" || mark.kind === "moveFrom");
    // 整段都不在最终状态里了（文字全删、段落标记也删了）：它的格式修订不出气泡，被删文字上的格式修订也不出
    // （WPS 实拍只有删除气泡；目前只有一份样例作证，见交付说明的未尽项）。
    const gone = markDeleted && !paragraph.runs.some((run) => run.text);
    if (paragraph.formatChange && !gone) {
      const draft = start(DOCX_BALLOON_KIND.FORMAT, paragraph.formatChange.author);
      draft.properties = formatLabels(paragraph.formatChange);
      draft.candidates.push(...paragraph.runs);
    }
    /** 同一段里挨着的、作者和改动属性都一样的格式修订并成一个气泡。 */
    let format: { draft: Draft; signature: string } | null = null;
    for (const run of paragraph.runs) {
      const deletion = run.deletedText ? runDeletionOf(run) : null;
      if (deletion) {
        const draft = deletionDraft(deletion);
        draft.text += run.deletedText;
        if (draft.revisionId === null) {
          draft.revisionId = deletion.id;
          draft.paragraphId = paragraph.id;
        }
        draft.candidates.push(run);
      }
      const change = deletion ? null : run.formatChange;
      if (change) {
        const labels = formatLabels(change);
        const signature = `${change.author ?? ""}\u0000${labels.join(",")}`;
        if (!format || format.signature !== signature) {
          const draft = start(DOCX_BALLOON_KIND.FORMAT, change.author);
          draft.properties = labels;
          format = { draft, signature };
        }
        format.draft.candidates.push(run);
      } else if (run.text) {
        format = null;
      }
      if (run.text) {
        open = null;
        if (rendered.has(run)) textRuns.push(run);
      }
    }
    if (mark && markDeleted) {
      const draft = deletionDraft(mark);
      draft.text += "\n";
      draft.candidates.push(paragraph);
    } else {
      open = null;
    }
  });

  const anchorIds = new WeakMap<object, string>();
  const list = drafts.map((draft): DocxRevisionBalloon => {
    const anchor =
      draft.candidates.find((candidate) => rendered.has(candidate)) ??
      textRuns[draft.nextText] ??
      textRuns[draft.nextText - 1];
    if (anchor) {
      const ids = anchorIds.get(anchor);
      anchorIds.set(anchor, ids ? `${ids} ${draft.id}` : draft.id);
    }
    return {
      id: draft.id,
      kind: draft.kind,
      author: draft.author,
      text: draft.text.replace(/\n+$/, ""),
      properties: draft.properties,
      revisionId: draft.revisionId,
      paragraphId: draft.paragraphId,
    };
  });
  return { list, anchorIds };
}
