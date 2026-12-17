import type { CSSProperties, ReactNode } from "react";

import type { DocxRun, DocxRunRevision } from "../../../generated/commands";
import { DOCX_COMMENT_ANCHOR_ACTIVE_ALPHA, DOCX_COMMENT_ANCHOR_ALPHA } from "../constants";
import type { LbCharLayout, LbRunLayout } from "../linebreak/paragraphLines";
import { emuToPx } from "./docxAnchorGeometry";
import { balloonAnchorNode } from "./docxBalloonAnchor";
import { baselineRaiseAttr, baselineRaiseStyle } from "./docxBaselineShift";
import { runImagesVisible } from "./docxImageContext";
import { DocxPicture } from "./DocxPicture";
import { renderTextWithTabs } from "./docxEditableText";
import {
  cssFontFamily,
  splitFontSegments,
  type DocxRunSpaceEdges,
  type DocxSpaceEdges,
} from "./docxFontStack";
import { renderLaidOutText, withRuby } from "./docxLineText";
import { colorValue, fontSizeValue, underlineDecorationStyle } from "./docxRenderStyles";
import type { DocxRunLineBox } from "./docxRunLineHeights";
import { withVertAlign } from "./docxVertAlign";
import { useDocxReviewActive, useDocxReviewConfig } from "./review/docxReviewContext";
import type { DocxReviewConfig } from "./review/docxReviewContext";
import {
  isMoveRevision,
  runBalloonDisplay,
  runDeletionOf,
  runReviewDisplay,
} from "./review/docxReviewModel";

function underlineStyle(run: DocxRun): CSSProperties {
  if (!run.style.underline) return { textDecoration: "none" };
  const ext = run.style;
  return {
    textDecorationLine: "underline",
    textDecorationStyle: underlineDecorationStyle(ext.underlineStyle),
    textDecorationColor: colorValue(ext.underlineColor),
  };
}

function runBaseStyle(
  run: DocxRun,
  lineHeight: CSSProperties["lineHeight"],
  verticalAlign: CSSProperties["verticalAlign"],
): CSSProperties {
  return {
    fontWeight: run.style.bold ? 700 : 400,
    fontStyle: run.style.italic ? "italic" : "normal",
    ...underlineStyle(run),
    color: colorValue(run.style.color),
    fontFamily: cssFontFamily(run.style.fontFamily),
    fontSize: fontSizeValue(run.style.sizeHalfPt),
    lineHeight,
    verticalAlign,
  };
}

/** 字符缩放的字画在 inline-block 里（docxLineText），装饰线靠逐层 inherit 传进去：分段 span 也要接上。 */
const INHERIT_DECORATION: CSSProperties = { textDecoration: "inherit" };

/**
 * Word 按字符分类选字体槽位（eastAsia / ascii / hAnsi / cs，受 w:hint 影响），见 docxFontStack。
 * layouts（自算断行的逐码位落版）有值时按它插引擎换行、补 letter-spacing；字体分段不变。
 */
function renderPlainRunText(
  run: DocxRun,
  text: string,
  layouts: readonly LbCharLayout[] | null,
  edges: DocxSpaceEdges | undefined,
): ReactNode {
  const primary = run.style.fontFamily ?? null;
  const segments = splitFontSegments(run, text, edges);
  let cursor = 0;
  const body = (segText: string): ReactNode => {
    if (!layouts) return renderTextWithTabs(segText);
    const length = Array.from(segText).length;
    cursor += length;
    const nodes = renderLaidOutText(segText, layouts.slice(cursor - length, cursor));
    // 只有一个节点时不包数组：数组子节点会多一层 Fragment fiber（大文档里数以万计），DOM 相同。
    return nodes.length === 1 ? nodes[0] : nodes;
  };
  if (segments.every((seg) => seg.font === primary && !seg.latin)) return body(text);
  const decoration = layouts?.some((layout) => layout.scale !== undefined)
    ? INHERIT_DECORATION
    : undefined;
  return segments.map((seg, segIndex) =>
    seg.font === primary && !seg.latin ? (
      <span key={segIndex} style={decoration}>
        {body(seg.text)}
      </span>
    ) : (
      // 换字体的分段 line-height: 0：行高已由段落 / run 按数据算好（docxLayout lineHeightValue），
      // 不让另一字体的 ascent/descent 按 CSS 规则把行盒撑高（宋体段落里的 Calibri 空格会让行盒多 1px）。
      <span
        key={segIndex}
        style={{ fontFamily: cssFontFamily(seg.font, seg.latin), lineHeight: 0, ...decoration }}
      >
        {body(seg.text)}
      </span>
    ),
  );
}
const renderRunText = withRuby(renderPlainRunText); // 注音 run 外包注音盒（docxRuby）

/** 插入单下划线、删除单删除线，都用作者色；移动修订改用双线。 */
function revisionStyle(
  revision: DocxRunRevision,
  review: DocxReviewConfig,
  line: "underline" | "line-through" | "line-through underline",
): CSSProperties {
  return {
    color: review.colorOf(revision.author),
    textDecorationLine: line,
    textDecorationStyle: isMoveRevision(revision) ? "double" : "solid",
  };
}

function CommentAnchor({
  run,
  raise,
  children,
}: {
  run: DocxRun;
  /** 基线上移（见 docxBaselineShift）：落在最外层，底色跟着文字走。 */
  raise: CSSProperties | undefined;
  children: ReactNode;
}) {
  const review = useDocxReviewConfig();
  const { activeCommentId } = useDocxReviewActive();
  const ids = run.commentIds ?? [];
  const threadIds = ids.map((id) => review.threadIdByComment.get(id) ?? id);
  // 嵌套批注取最内层（最后开始的那条）作为悬停 / 点击目标与底色来源。
  const ownerId = threadIds[threadIds.length - 1] ?? "";
  const active = activeCommentId !== null && threadIds.includes(activeCommentId);
  const color = review.colorOf(review.commentById.get(ownerId)?.author);
  return (
    <span
      data-docx-comment-ids={ids.join(" ")}
      data-docx-run-id={run.id}
      data-docx-comment-active={active ? "" : undefined}
      style={{
        backgroundColor: `${color}${active ? DOCX_COMMENT_ANCHOR_ACTIVE_ALPHA : DOCX_COMMENT_ANCHOR_ALPHA}`,
        ...raise,
      }}
      onMouseEnter={() => review.hoverComment(ownerId)}
      onMouseLeave={() => review.hoverComment(null)}
      onClick={() => review.selectComment(ownerId)}
    >
      {children}
    </span>
  );
}

interface DocxRunSpanProps {
  run: DocxRun;
  /** 自算断行的落版（正文 / 被删文字逐码位）；没有时按浏览器断行渲染（旧 DOM）。 */
  layout?: LbRunLayout | null;
  /** 正文 / 被删文字两端的邻字（半角空格取字体用，见 paragraphSpaceEdges）；不给时按段首 / 段末算。 */
  spaceEdges?: DocxRunSpaceEdges;
}

/**
 * 一个 run 在当前修订视图下的渲染：正文（插入时加作者色下划线）+ 被删文字（删除线，不可编辑）。
 * 被删文字带 data-docx-deleted，readEditableText 会跳过，编辑读回仍是最终版口径。
 * 接受 / 拒绝由 DocxRevisionClickLayer 按 data-docx-revision-id 事件委托处理，这里只负责渲染。
 * 气泡模式（review.balloons）：被删文字不进行内，要给修订气泡定位的 run 在开头放一个零宽定位点。
 *
 * 写成普通函数而不是组件（review 由段落传入）：长文档里 run 数以十万计，每个 run 少一层 fiber，DOM 不变。
 * 返回的节点带 key = run.id，可直接放进数组。
 * lineBox：混排字体 / 字号的段落里这个 run 自己的行盒（见 docxRunLineHeights）；缺省继承段落。
 *   行盒里文字不在正中（raisePt ≠ 0）时外面多包一层 span 承担行盒：它带行高并反向偏移，
 *   run 本身不参与行高、偏移回来，于是各 run 的文字仍在同一条基线上，只是行盒相对基线挪了位置。
 * raise：整段文字相对 CSS 默认位置的基线上移（见 docxBaselineShift），有值时 run 不参与行高。
 */
export function docxRunNode(
  run: DocxRun,
  review: DocxReviewConfig,
  layout: LbRunLayout | null = null,
  spaceEdges?: DocxRunSpaceEdges,
  lineBox?: DocxRunLineBox,
  raise?: CSSProperties,
): ReactNode {
  const display = review.balloons ? runBalloonDisplay(run) : runReviewDisplay(run, review.view);
  const formatChange = review.markup ? run.formatChange : null;
  const images = runImagesVisible(run, review.layoutView) ? (run.images ?? []) : [];
  const balloonIds = review.balloons ? review.balloonAnchorOf(run) : undefined;

  let body: ReactNode = null;
  if (display.text) {
    const content = renderRunText(run, display.text, layout?.text ?? null, spaceEdges?.text);
    body = display.insertion ? (
      <ins
        data-docx-revision={display.insertion.kind}
        data-docx-revision-id={display.insertion.id}
        title={review.describeRevision(display.insertion)}
        style={revisionStyle(display.insertion, review, "underline")}
      >
        {content}
      </ins>
    ) : (
      content
    );
  }

  let deleted: ReactNode = null;
  if (display.deletedText) {
    const content = renderRunText(
      run,
      display.deletedText,
      layout?.deleted ?? null,
      spaceEdges?.deleted,
    );
    deleted = display.deletion ? (
      <del
        data-docx-deleted=""
        data-docx-revision={display.deletion.kind}
        data-docx-revision-id={display.deletion.id}
        contentEditable={false}
        title={review.describeRevision(display.deletion)}
        style={revisionStyle(
          display.deletion,
          review,
          display.insertion ? "line-through underline" : "line-through",
        )}
      >
        {content}
      </del>
    ) : (
      <span data-docx-deleted="" contentEditable={false}>
        {content}
      </span>
    );
  }

  // 只有正文时作为唯一子节点传入：文字直接成为 span 的文本内容，不再多一层文本 fiber（DOM 相同）。
  const content =
    deleted === null && images.length === 0 && !balloonIds ? (
      body
    ) : (
      <>
        {balloonIds ? balloonAnchorNode(balloonIds, runDeletionOf(run) !== null) : null}
        {body}
        {deleted}
        {images.map((image, index) => (
          <DocxPicture
            key={`${image.relationshipId}-${index}`}
            relationshipId={image.relationshipId}
            width={emuToPx(image.widthEmu)}
            height={emuToPx(image.heightEmu)}
          />
        ))}
      </>
    );
  const anchored = review.markup && Boolean(run.commentIds?.length);
  const ownRaise = raise ? undefined : baselineRaiseStyle(lineBox?.raisePt ?? 0);
  const lift = raise ?? ownRaise;
  const span = (
    <span
      key={anchored || ownRaise ? undefined : run.id}
      style={runBaseStyle(
        run,
        lift ? 0 : (lineBox?.lineHeight ?? "inherit"),
        anchored ? undefined : lift?.verticalAlign,
      )}
      title={formatChange ? review.describeFormatChange(formatChange) : undefined}
      data-docx-format-change={formatChange ? "" : undefined}
      data-docx-line-natural={lift ? undefined : lineBox?.natural}
    >
      {withVertAlign(run.style, content)}
    </span>
  );
  const node = anchored ? (
    <CommentAnchor key={ownRaise ? undefined : run.id} run={run} raise={lift}>
      {span}
    </CommentAnchor>
  ) : (
    span
  );
  if (!ownRaise || !lineBox) return node;
  return (
    <span
      key={run.id}
      data-docx-line-raise={baselineRaiseAttr(lineBox.raisePt)}
      data-docx-line-natural={lineBox.natural}
      style={{
        fontFamily: cssFontFamily(run.style.fontFamily),
        fontSize: fontSizeValue(run.style.sizeHalfPt),
        lineHeight: lineBox.lineHeight,
        verticalAlign: `${-lineBox.raisePt}pt`,
      }}
    >
      {node}
    </span>
  );
}

/** 组件形式（单元格旧路径与单测用）；正文与单元格段落直接调 docxRunNode。 */
export function DocxRunSpan({ run, layout = null, spaceEdges }: DocxRunSpanProps) {
  return docxRunNode(run, useDocxReviewConfig(), layout, spaceEdges);
}
