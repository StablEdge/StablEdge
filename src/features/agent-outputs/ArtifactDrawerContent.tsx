import { useTranslation } from "react-i18next";
import {
  useArtifactOutputStore,
  type ArtifactPanelSection,
} from "../../stores/artifactOutputStore";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { QuestionPanel } from "../chat/master-slave/question/QuestionPanel";
import { ArtifactListPanel } from "./ArtifactListPanel";
import { ArtifactNewQuestionNotice } from "./ArtifactNewQuestionNotice";
import { ArtifactPanelWindowButtons } from "./ArtifactPanelWindowButtons";
import {
  ARTIFACT_ENTRY_COUNT_ARTIFACTS_ONLY,
  ARTIFACT_ENTRY_COUNT_WITH_QUESTIONS,
  ARTIFACT_ENTRY_LAYOUT,
  ARTIFACT_ENTRY_SIBLING_GAP_PX,
  ARTIFACT_PANEL_HEADER_CLASS,
  ARTIFACT_PANEL_NOTICE_CLASS,
  ARTIFACT_PANEL_TITLE_CLASS,
  artifactEntryBarWidthPx,
} from "./drawerConstants";

export interface ArtifactDrawerContentProps {
  threadId: string | null;
  /** 当前对话有待确定表时为它的 id，否则 null（只有产物面板）。 */
  masterId: string | null;
  /** 当前显示的面板；没有待确定表时恒为产物。 */
  section: ArtifactPanelSection;
  canDock: boolean;
  docked: boolean;
  /** 产物面板里的「新问题」横条被点时切到待确定。 */
  onOpenQuestions: () => void;
}

/**
 * 入口栏浮在标题栏右端时，标题栏为它预留的宽度（入口栏宽 + 与图钉之间的间距）；
 * 常驻原位（窗口已让到它下方）或隐藏时不预留。
 */
function entryBarReservePx(masterId: string | null): number {
  if (ARTIFACT_ENTRY_LAYOUT !== "header") return 0;
  const count = masterId
    ? ARTIFACT_ENTRY_COUNT_WITH_QUESTIONS
    : ARTIFACT_ENTRY_COUNT_ARTIFACTS_ONLY;
  return artifactEntryBarWidthPx(count) + ARTIFACT_ENTRY_SIBLING_GAP_PX;
}

/**
 * 窗口内容：标题栏是当前面板的名字 + 图钉 / 关闭，下方是产物列表或待确定。
 * 面板由一级入口栏（[待确定][产物]）切换，窗口里不再有分段开关。
 */
export function ArtifactDrawerContent({
  threadId,
  masterId,
  section,
  canDock,
  docked,
  onOpenQuestions,
}: ArtifactDrawerContentProps) {
  const { t } = useTranslation("chat");
  const { t: tArtifacts } = useTranslation("artifacts");
  const pinned = useArtifactOutputStore((state) => state.pinned);
  const showQuestions = masterId !== null && section === "questions";
  // 产物列表自己会挂起浏览器视图；待确定面板没有它，由这里补上。
  useOverlayBrowserAvoidance(!docked && showQuestions);
  const title = showQuestions
    ? t("masterSlave.question.section.questions")
    : tArtifacts("panel.title");
  const reserve = entryBarReservePx(masterId);
  return (
    <section data-window-control="true" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className={ARTIFACT_PANEL_HEADER_CLASS}>
        <h2 className={ARTIFACT_PANEL_TITLE_CLASS} data-testid="artifact-drawer-title">
          {title}
        </h2>
        <ArtifactPanelWindowButtons canDock={canDock} />
        {reserve > 0 ? (
          <span
            className="shrink-0"
            style={{ width: reserve }}
            aria-hidden="true"
            data-testid="artifact-header-entry-reserve"
          />
        ) : null}
      </header>
      {masterId && !showQuestions ? (
        <ArtifactNewQuestionNotice masterId={masterId} onOpen={onOpenQuestions} />
      ) : null}
      {pinned && !canDock ? (
        <p className={ARTIFACT_PANEL_NOTICE_CLASS} role="status">
          {tArtifacts("panel.dockSuspended")}
        </p>
      ) : null}
      {showQuestions ? (
        <QuestionPanel masterId={masterId} />
      ) : (
        <ArtifactListPanel
          threadId={threadId}
          canDock={canDock}
          docked={docked}
          hideWindowButtons
        />
      )}
    </section>
  );
}
