import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type {
  DocxBlock,
  DocxInspectResult,
  DocxRunRevision,
  DocxRunRevisionKind,
} from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import {
  ReviewActiveContext,
  ReviewConfigContext,
  type DocxReviewActive,
  type DocxReviewConfig,
  type DocxReviewEditing,
} from "./docxReviewContext";
import { threadAnchorRuns } from "./docxCommentAnchors";
import {
  anchoredParagraphIdsOf,
  buildCommentThreads,
  createAuthorColorOf,
  hasReviewContent,
  paragraphHasReviewMarks,
  reviewAuthorsOf,
  threadIdByComment,
} from "./docxReviewModel";
import { balloonAnchorSourceOf, blocksForView } from "./docxReviewVisibility";
import { buildRevisionBalloons, EMPTY_REVISION_BALLOONS } from "./docxRevisionBalloons";

const REVISION_KEY: Record<DocxRunRevisionKind, string> = {
  ins: "office.docx.review.revisionIns",
  del: "office.docx.review.revisionDel",
  moveFrom: "office.docx.review.revisionMoveFrom",
  moveTo: "office.docx.review.revisionMoveTo",
};

type ReviewModel = Pick<
  DocxInspectResult,
  "blocks" | "comments" | "revisions" | "people" | "sections"
>;

/**
 * 气泡模式下正文实际排的块：与 DocxPageRenderer 同一个视图变换，也按节分别做（接段不跨节）。
 * 修订气泡据此认哪些定位点真排进了正文。
 */
function balloonViewBlocks(blocks: DocxBlock[], sections: ReviewModel["sections"]): DocxBlock[] {
  if (!sections || sections.length <= 1) return blocksForView(blocks, DOCX_REVIEW_VIEW.FINAL, true);
  const out: DocxBlock[] = [];
  let offset = 0;
  for (const section of sections) {
    const own = blocks.slice(offset, offset + section.blockCount);
    out.push(...blocksForView(own, DOCX_REVIEW_VIEW.FINAL, true));
    offset += section.blockCount;
  }
  return out;
}

interface DocxReviewProviderProps {
  model: ReviewModel;
  view: DocxReviewView;
  /**
   * 带标记视图用气泡模式（被删文字和格式修订列在批注栏，正文按最终状态排）；不传时被删文字在行内画删除线。
   * 只在文档有修订时生效：没有修订的文档走的路径不变。
   */
  balloons?: boolean;
  /** 编辑交互；不传时只读（含修订 / 批注的段落不可编辑）。 */
  editing?: DocxReviewEditing | null;
  children: ReactNode;
}

/** 编辑器顶层提供修订显示配置；悬停 / 选中批注放在单独的 context，只让锚点和气泡重渲染。 */
export function DocxReviewProvider({
  model,
  view,
  balloons = false,
  editing = null,
  children,
}: DocxReviewProviderProps) {
  const { t } = useTranslation("editor");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { blocks, comments, revisions, people, sections } = model;
  const balloonMode = balloons && view === DOCX_REVIEW_VIEW.MARKUP && (revisions?.length ?? 0) > 0;
  const revisionBalloons = useMemo(
    () =>
      balloonMode
        ? buildRevisionBalloons(blocks, balloonViewBlocks(blocks, sections))
        : EMPTY_REVISION_BALLOONS,
    [balloonMode, blocks, sections],
  );

  const config = useMemo<DocxReviewConfig>(() => {
    const anchored = anchoredParagraphIdsOf(comments);
    const markup = view === DOCX_REVIEW_VIEW.MARKUP;
    const authorName = (author: string | null | undefined) =>
      author ? author : t("office.docx.review.unknownAuthor");
    const describeRevision = (revision: DocxRunRevision) =>
      t(REVISION_KEY[revision.kind], { author: authorName(revision.author) });
    const threads = buildCommentThreads(comments);
    return {
      view,
      markup,
      showRail: markup && hasReviewContent({ comments, revisions }),
      balloons: balloonMode,
      connectors: balloons && markup,
      layoutView: balloonMode ? DOCX_REVIEW_VIEW.FINAL : view,
      revisionBalloons: revisionBalloons.list,
      balloonAnchorOf: (run) => revisionBalloons.anchorIds.get(balloonAnchorSourceOf(run)),
      colorOf: createAuthorColorOf(people, reviewAuthorsOf({ comments, revisions })),
      threads,
      commentById: new Map((comments ?? []).map((comment) => [comment.id, comment])),
      threadIdByComment: threadIdByComment(threads),
      anchorRunByThread: threadAnchorRuns(threads, blocks),
      // 文档编辑保护不让改正文：全部锁定。修订模式：编辑写成 ins / del，不会冲掉已有修订，
      // 所有段落都可编辑（写入中除外）。
      isParagraphLocked:
        editing?.policy?.editText === false
          ? () => true
          : editing?.revisionMode
            ? () => editing.busy
            : (block) => paragraphHasReviewMarks(block, anchored),
      authorName,
      describeRevision,
      describeParagraphMark: (revision) =>
        t("office.docx.review.paragraphMark", { detail: describeRevision(revision) }),
      describeFormatChange: (change) =>
        change.before
          ? t("office.docx.review.formatChangeBefore", {
              author: authorName(change.author),
              before: change.before,
            })
          : t("office.docx.review.formatChange", { author: authorName(change.author) }),
      hoverComment: setHoveredId,
      selectComment: setSelectedId,
      editing,
    };
  }, [
    blocks,
    comments,
    revisions,
    people,
    view,
    editing,
    t,
    balloons,
    balloonMode,
    revisionBalloons,
  ]);

  const active = useMemo<DocxReviewActive>(
    () => ({ activeCommentId: hoveredId ?? selectedId, selectedCommentId: selectedId }),
    [hoveredId, selectedId],
  );

  return (
    <ReviewConfigContext.Provider value={config}>
      <ReviewActiveContext.Provider value={active}>{children}</ReviewActiveContext.Provider>
    </ReviewConfigContext.Provider>
  );
}
