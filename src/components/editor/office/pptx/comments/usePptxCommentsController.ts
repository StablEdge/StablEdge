import { useCallback, useMemo, useState } from "react";

import { createAuthorColorOf } from "../../../../../features/office-docx/ui/review/docxReviewModel";
import { useDocxRevisionAuthor } from "../../../../../features/office-docx/ui/review/useDocxRevisionAuthor";
import type { PptxModel } from "../model/pptxModel";
import {
  PPTX_COMMENT_PANE_DEFAULT_VISIBLE,
  PPTX_COMMENT_SCOPE,
  type PptxCommentScope,
} from "./pptxCommentConstants";
import { newCommentPoint } from "./pptxCommentPlacement";
import {
  EMPTY_PPTX_COMMENTS,
  buildPptxCommentThreads,
  commentAuthorsOf,
  type PptxCommentThread,
} from "./pptxCommentTypes";
import {
  usePptxCommentActions,
  type PptxCommentHistoryPort,
  type PptxCommentSessionLike,
} from "./usePptxCommentActions";

export interface PptxCommentsControllerOptions {
  path: string;
  model: PptxModel | null;
  session: PptxCommentSessionLike;
  currentSlideIndex: number;
  goToSlide: (index: number) => void;
  /** 当前选区的第一个对象（UIUX 的 primarySelectedShapeId）；没有为 null。 */
  selectedShapeId: () => string | null;
  /** 只读（如 Agent 写入审阅中）：卡片照常显示，操作按钮隐藏。 */
  readOnly?: boolean;
  /** 撤销栈（不传时只写盘不登记）。 */
  history?: PptxCommentHistoryPort;
}

/**
 * 「新建批注」的目标（右键菜单等入口用）：不传时取当前页和当前选区。
 * shapeId 传 null 表示不贴对象（放在页面空处）。
 */
export interface PptxCommentComposeTarget {
  slideIndex?: number;
  shapeId?: string | null;
}

/** 批注界面的全部状态：OfficeEditorBody 建一份，经 PptxCommentsProvider 给功能区、画布、批注栏用。 */
export function usePptxCommentsController(options: PptxCommentsControllerOptions) {
  const { path, model, session, currentSlideIndex, goToSlide, selectedShapeId } = options;
  const comments = model?.comments ?? EMPTY_PPTX_COMMENTS;
  const actions = usePptxCommentActions(path, session, options.history);
  const { author } = useDocxRevisionAuthor();
  // 显隐跟着文件走：同一个文件里保持用户上次的选择，换了文件回到默认（收起）。
  const [shown, setShown] = useState({ path, visible: PPTX_COMMENT_PANE_DEFAULT_VISIBLE });
  const visible = shown.path === path ? shown.visible : PPTX_COMMENT_PANE_DEFAULT_VISIBLE;
  const setVisible = useCallback((next: boolean) => setShown({ path, visible: next }), [path]);
  const [scope, setScope] = useState<PptxCommentScope>(PPTX_COMMENT_SCOPE.SLIDE);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** 正在新建的批注落在哪一页；null 为没在新建。 */
  const [composeSlide, setComposeSlide] = useState<number | null>(null);
  /** 点「新建批注」那一刻选中的对象：在批注栏里打字时画布选区可能已经变了。 */
  const [composeShapeId, setComposeShapeId] = useState<string | null>(null);

  const threadsBySlide = useMemo<PptxCommentThread[][]>(
    () => comments.slides.map((entries, index) => buildPptxCommentThreads(entries, index)),
    [comments],
  );
  const colorOf = useMemo(() => createAuthorColorOf(null, commentAuthorsOf(comments)), [comments]);
  /** 全文件的批注串数（含已解决，不含回复），与批注栏「全部」页的计数同口径；按钮角标用。 */
  const totalThreads = useMemo(
    () => threadsBySlide.reduce((sum, threads) => sum + threads.length, 0),
    [threadsBySlide],
  );
  const slideThreads = threadsBySlide[currentSlideIndex] ?? [];
  const listed = scope === PPTX_COMMENT_SCOPE.ALL ? threadsBySlide.flat() : slideThreads;

  // 目标页不是当前页时先翻过去；页和对象都在这一刻记下，不依赖下一次渲染的选区。
  const startComposing = useCallback(
    (target?: PptxCommentComposeTarget) => {
      const slideIndex = target?.slideIndex ?? currentSlideIndex;
      if (slideIndex !== currentSlideIndex) goToSlide(slideIndex);
      setComposeShapeId(target?.shapeId !== undefined ? target.shapeId : selectedShapeId());
      setComposeSlide(slideIndex);
      setVisible(true);
      setScope(PPTX_COMMENT_SCOPE.SLIDE);
    },
    [currentSlideIndex, goToSlide, selectedShapeId, setVisible],
  );

  const addComment = useCallback(
    async (text: string): Promise<boolean> => {
      if (composeSlide === null) return false;
      const slide = model?.slides[composeSlide];
      if (!slide) return false;
      const existing = comments.slides[composeSlide] ?? [];
      const point = newCommentPoint(slide, existing, composeShapeId);
      return actions.run({ kind: "add", slideIndex: composeSlide, text, author, ...point });
    },
    [model, composeSlide, composeShapeId, comments, actions, author],
  );

  const selectThread = useCallback(
    (thread: PptxCommentThread) => {
      setActiveId(thread.id);
      if (thread.slideIndex !== currentSlideIndex) goToSlide(thread.slideIndex);
    },
    [currentSlideIndex, goToSlide],
  );

  return {
    format: comments.format,
    slideWidthEmu: model?.slideWidthEmu ?? 0,
    slideHeightEmu: model?.slideHeightEmu ?? 0,
    currentSlideIndex,
    threadsBySlide,
    totalThreads,
    slideThreads,
    listed,
    colorOf,
    visible,
    setVisible,
    scope,
    setScope,
    activeId,
    setActiveId,
    hoverId,
    setHoverId,
    selectThread,
    // 新建中翻到别的页时输入框收起，翻回来再出现：批注只会落在开始新建的那一页。
    composing: composeSlide === currentSlideIndex,
    startComposing,
    cancelComposing: () => setComposeSlide(null),
    addComment,
    // 撤销 / 重做写盘期间按钮同样置灰。
    editing: options.readOnly
      ? null
      : { ...actions, busy: actions.busy || Boolean(options.history?.busy), author },
  };
}

export type PptxCommentsController = ReturnType<typeof usePptxCommentsController>;
