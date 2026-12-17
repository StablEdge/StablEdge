import { useCallback, useContext, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  DOCX_CHANGE_BAR_OFFSET_PX,
  DOCX_CHANGE_BAR_WIDTH_PX,
  DOCX_MARKUP_RAIL_GAP_PX,
  DOCX_MARKUP_RAIL_WIDTH_PX,
  DOCX_REVIEW_CHANGE_BAR_COLOR,
} from "../../constants";
import { DocxCommentThreadCard } from "./DocxCommentThreadCard";
import { DocxMarkupConnectors, type MarkupConnector } from "./DocxMarkupConnectors";
import { DocxRevisionBalloonCard } from "./DocxRevisionBalloonCard";
import {
  MarkupFirstPageOddContext,
  useDocxReviewActive,
  useDocxReviewConfig,
} from "./docxReviewContext";
import { usePageMarkupLayout } from "./usePageMarkupLayout";

/**
 * 纸外批注栏：只用语义 token（随应用主题），字体回到界面字体，不继承纸面的文档字体与黑字。
 * 自己带底色和左边线：卡片（bg-surface-elevated）在深色下与滚动区底色同色，没有底色会融成一片。
 * 气泡比一页还高时在栏内滚动，不画到下一页的批注栏里。
 */
const RAIL_CLASS =
  "overflow-y-auto overflow-x-hidden border-l border-line bg-surface font-sans text-caption text-fg";

interface DocxPageMarkupProps {
  zoom: number;
  pageWidth: number;
  pageHeight: number;
  paddingLeft: number;
  /** 右页边距与本页在本节里的序号（从 0 起）：偶数页的竖线画在版心右边。缺省按奇数页。 */
  paddingRight?: number;
  pageIndex?: number;
  /** 首节首页：没有正文锚点的批注放这里。 */
  includeOrphans: boolean;
}

/**
 * 一页的修订标记层，挂在页面盒（position: relative）里：
 * - 外侧页边竖线（奇数页左、偶数页右）：段落里有修订的行、带修订的表格行、段落属性修订的整段；
 * - 右侧批注栏：页面宽度之外，气泡（批注串；气泡模式下还有被删文字、格式修订）按锚点 Y 对齐并互相避让；
 * - 气泡指回正文的连线（review.connectors）。
 * 只在带标记视图出现；批注栏另需文档有批注或修订。
 */
export function DocxPageMarkup({
  zoom,
  pageWidth,
  pageHeight,
  paddingLeft,
  paddingRight = 0,
  pageIndex = 0,
  includeOrphans,
}: DocxPageMarkupProps) {
  const { t } = useTranslation("editor");
  const review = useDocxReviewConfig();
  const { activeCommentId, selectedCommentId } = useDocxReviewActive();
  const layerRef = useRef<HTMLDivElement>(null);
  const getPage = useCallback(() => layerRef.current?.parentElement ?? null, []);
  const { layout, registerBubble } = usePageMarkupLayout({
    getPage,
    enabled: review.markup,
    zoom,
    pageHeight,
    threads: review.threads,
    anchorRunByThread: review.anchorRunByThread,
    includeOrphans,
    selectedId: selectedCommentId,
  });
  const threadById = useMemo(
    () => new Map(review.threads.map((thread) => [thread.id, thread])),
    [review.threads],
  );
  const balloonById = useMemo(
    () => new Map(review.revisionBalloons.map((balloon) => [balloon.id, balloon])),
    [review.revisionBalloons],
  );
  const oddPage = (pageIndex % 2 === 0) === useContext(MarkupFirstPageOddContext);
  if (!review.markup) return null;
  const connectors: MarkupConnector[] = [];
  if (review.connectors && review.showRail) {
    for (const bubble of layout.bubbles) {
      const owner = threadById.get(bubble.id)?.root ?? balloonById.get(bubble.id);
      if (!owner || !bubble.origin) continue;
      connectors.push({
        id: bubble.id,
        color: review.colorOf(owner.author),
        fromX: bubble.origin.left,
        fromY: bubble.origin.bottom,
        bubbleTop: bubble.top,
      });
    }
  }
  const barLeft = oddPage
    ? paddingLeft - DOCX_CHANGE_BAR_OFFSET_PX
    : pageWidth - paddingRight + DOCX_CHANGE_BAR_OFFSET_PX - DOCX_CHANGE_BAR_WIDTH_PX;

  return (
    <>
      <div
        ref={layerRef}
        aria-hidden
        data-docx-change-bars=""
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        {layout.bars.map((bar) => (
          <span
            key={`${bar.top}:${bar.height}`}
            data-docx-change-bar=""
            style={{
              position: "absolute",
              left: barLeft,
              top: bar.top,
              height: bar.height,
              width: DOCX_CHANGE_BAR_WIDTH_PX,
              backgroundColor: DOCX_REVIEW_CHANGE_BAR_COLOR,
            }}
          />
        ))}
      </div>
      {review.showRail ? (
        <aside
          aria-label={t("office.docx.review.railTitle")}
          data-docx-markup-rail=""
          className={RAIL_CLASS}
          style={{
            position: "absolute",
            top: 0,
            left: pageWidth,
            width: DOCX_MARKUP_RAIL_WIDTH_PX,
            height: pageHeight,
          }}
        >
          {layout.bubbles.map((bubble) => {
            const thread = threadById.get(bubble.id);
            const balloon = thread ? undefined : balloonById.get(bubble.id);
            if (balloon) {
              return (
                <DocxRevisionBalloonCard
                  key={balloon.id}
                  balloon={balloon}
                  top={bubble.top}
                  left={DOCX_MARKUP_RAIL_GAP_PX}
                  cardRef={(el) => registerBubble(balloon.id, el)}
                />
              );
            }
            if (!thread) return null;
            return (
              <DocxCommentThreadCard
                key={thread.id}
                thread={thread}
                top={bubble.top}
                left={DOCX_MARKUP_RAIL_GAP_PX}
                active={activeCommentId === thread.id}
                cardRef={(el) => registerBubble(thread.id, el)}
              />
            );
          })}
        </aside>
      ) : null}
      {/* 画在批注栏之上：最后一段要跨进批注栏接到气泡左缘。 */}
      <DocxMarkupConnectors
        connectors={connectors}
        turnX={pageWidth - paddingRight}
        endX={pageWidth + DOCX_MARKUP_RAIL_GAP_PX}
        height={pageHeight}
      />
    </>
  );
}
