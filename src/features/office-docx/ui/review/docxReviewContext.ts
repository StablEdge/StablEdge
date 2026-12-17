import { createContext, useContext } from "react";

import type {
  DocxComment,
  DocxFormatChange,
  DocxRevision,
  DocxRun,
  DocxRunRevision,
} from "../../../../generated/commands";
import { DOCX_REVIEW_DEFAULT_VIEW, DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import type { DocxEditPolicy } from "../../model/docxProtection";
import type { DocxProtectedCopy } from "./useDocxProtectedCopy";
import type { DocxAnchorRun } from "./docxCommentAnchors";
import {
  createAuthorColorOf,
  paragraphHasReviewMarks,
  type AuthorColorOf,
  type DocxCommentThread,
  type DocxParagraphModel,
} from "./docxReviewModel";
import type { DocxReviewIntent } from "./docxReviewActions";
import type { DocxRevisionBalloon } from "./docxRevisionBalloons";

/** 编辑交互（第 4 期）：修订模式、修订人与立即写入的操作入口。只读场景为 null。 */
export interface DocxReviewEditing {
  revisionMode: boolean;
  /** 正在写入：按钮不可用，段落暂不进入编辑。 */
  busy: boolean;
  author: string;
  /** 页面上一处修订对应的汇总项；本地未保存的修订没有（返回 undefined）。 */
  revisionOf: (
    revisionId: string,
    kind: string | null,
    paragraphId: string | null,
  ) => DocxRevision | undefined;
  run: (intent: DocxReviewIntent) => Promise<boolean>;
  /** 文档编辑保护的策略（docxEditPolicy）；不传时按没有保护处理。 */
  policy?: DocxEditPolicy;
  /** 受保护文档「复制一份来改」；不传时提示条不显示这个按钮。 */
  protectedCopy?: DocxProtectedCopy;
}

/**
 * 修订显示的共享配置：视图、作者色、批注串、编辑锁定与文案。由编辑器在顶层提供
 * （DocxReviewProvider），段落 / run / 表格 / 页边标记区按需读取，免得层层透传 props。
 * 修订模式开时 isParagraphLocked 只在写入中锁定；关时保持第 2 期的保护（含修订 / 批注的段落只读）。
 * 文档编辑保护不让改正文时（只读 / 仅批注），所有段落都锁定。
 */
export interface DocxReviewConfig {
  view: DocxReviewView;
  /** 带标记视图：修订装饰、批注锚点底色、页边竖线。 */
  markup: boolean;
  /** 页边标记区：文档有批注或修订且处于带标记视图。 */
  showRail: boolean;
  /**
   * 气泡模式（带标记视图、文档有修订时）：正文按最终状态排，被删文字和格式修订列在批注栏的修订气泡里。
   * 关着时被删文字在行内画删除线。
   */
  balloons: boolean;
  /** 气泡（批注、修订）画指回正文的连线：带标记视图且开了气泡模式（只有批注、没有修订的文档也画）。 */
  connectors: boolean;
  /** 排版口径的视图：气泡模式下是最终状态（被删文字不占位），其余同 view。量字、断行、行高、分页都用它。 */
  layoutView: DocxReviewView;
  revisionBalloons: readonly DocxRevisionBalloon[];
  /** 正文里这个 run 给哪些修订气泡定位（气泡 id，空格分隔）；不定位时 undefined。 */
  balloonAnchorOf: (run: DocxRun) => string | undefined;
  colorOf: AuthorColorOf;
  threads: readonly DocxCommentThread[];
  commentById: ReadonlyMap<string, DocxComment>;
  /** 批注 id（含回复）→ 批注串 id；高亮、选中都按串。 */
  threadIdByComment: ReadonlyMap<string, string>;
  /** 批注串 → 定位 run（段落 id + 段内 run id）：气泡只在这个 run 所在页出现。 */
  anchorRunByThread: ReadonlyMap<string, DocxAnchorRun>;
  isParagraphLocked: (block: DocxParagraphModel) => boolean;
  authorName: (author: string | null | undefined) => string;
  describeRevision: (revision: DocxRunRevision) => string | undefined;
  describeParagraphMark: (revision: DocxRunRevision) => string | undefined;
  describeFormatChange: (change: DocxFormatChange) => string | undefined;
  hoverComment: (commentId: string | null) => void;
  selectComment: (commentId: string | null) => void;
  editing: DocxReviewEditing | null;
}

export interface DocxReviewActive {
  /** 高亮的批注：悬停优先，其次是点击选中的。 */
  activeCommentId: string | null;
  /** 点击选中的批注：气泡布局把它钉在锚点旁（悬停不重排，免得气泡在鼠标下跳动）。 */
  selectedCommentId: string | null;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();
const noop = () => {};

/** 没有 Provider 时（单测、旧调用方）：带标记视图、无批注栏；没有修订的段落照常可编辑。 */
export const DEFAULT_DOCX_REVIEW_CONFIG: DocxReviewConfig = {
  view: DOCX_REVIEW_DEFAULT_VIEW,
  markup: DOCX_REVIEW_DEFAULT_VIEW === DOCX_REVIEW_VIEW.MARKUP,
  showRail: false,
  balloons: false,
  connectors: false,
  layoutView: DOCX_REVIEW_DEFAULT_VIEW,
  revisionBalloons: [],
  balloonAnchorOf: () => undefined,
  colorOf: createAuthorColorOf(null),
  threads: [],
  commentById: new Map(),
  threadIdByComment: new Map(),
  anchorRunByThread: new Map(),
  isParagraphLocked: (block) => paragraphHasReviewMarks(block, EMPTY_IDS),
  authorName: (author) => author ?? "",
  describeRevision: () => undefined,
  describeParagraphMark: () => undefined,
  describeFormatChange: () => undefined,
  hoverComment: noop,
  selectComment: noop,
  editing: null,
};

export const ReviewConfigContext = createContext<DocxReviewConfig>(DEFAULT_DOCX_REVIEW_CONFIG);
export const ReviewActiveContext = createContext<DocxReviewActive>({
  activeCommentId: null,
  selectedCommentId: null,
});

/**
 * 本节第一页的页码是否奇数：变更竖线画在外侧页边（奇数页左、偶数页右）。单独一个 context：
 * 前面的节量出页数后只有页边标记层跟着变，纸面（memo）不重渲染、也不重新分页。
 */
export const MarkupFirstPageOddContext = createContext(true);

export function useDocxReviewConfig(): DocxReviewConfig {
  return useContext(ReviewConfigContext);
}

export function useDocxReviewActive(): DocxReviewActive {
  return useContext(ReviewActiveContext);
}
