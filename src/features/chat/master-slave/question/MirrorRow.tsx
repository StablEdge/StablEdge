import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, LocateFixed, MessageCircleQuestion, Puzzle } from "../../../../shared/ui/icons";
import { getToolDisplay } from "../../../../components/Chat/chatCards/toolDisplay";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { StatusTag } from "../../../../shared/ui/StatusTag";
import {
  ARTIFACT_ROW_ACTION_CLASS,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
} from "../../../agent-outputs/drawerConstants";
import { formatPeekTimeMs } from "../../../agent-outputs/artifactRows";
import { dedupeSummary } from "../../decision-card/dedupeSummary";
import type { KnownThreadQuestion } from "./questionApi";
import {
  mirrorIcon,
  mirrorOutcomeKey,
  mirrorState,
  mirrorStateKey,
  mirrorSummary,
  mirrorTitleKey,
  mirrorTone,
  type MirrorIcon,
} from "./mirrorModel";
import { revealMirror } from "./mirrorReveal";
import { MIRROR_I18N, MIRROR_STATE, MIRROR_TEXT_SEPARATOR } from "./mirrorConstants";
import { QUESTION_ICON_SIZE } from "./constants";
import {
  MIRROR_GONE_CLASS,
  MIRROR_ICON_CLASS,
  MIRROR_ROW_CLASS,
  MIRROR_ROW_WRAP_CLASS,
  MIRROR_TEXT_CLASS,
  MIRROR_TIME_CLASS,
  MIRROR_TITLE_CLASS,
} from "./mirrorStyles";

function MirrorIconView({ icon }: { icon: MirrorIcon }) {
  if (icon.kind === "tool") return <>{getToolDisplay(icon.toolName, QUESTION_ICON_SIZE).icon}</>;
  if (icon.kind === "key") return <KeyRound size={QUESTION_ICON_SIZE} aria-hidden />;
  if (icon.kind === "plugin") return <Puzzle size={QUESTION_ICON_SIZE} aria-hidden />;
  return <MessageCircleQuestion size={QUESTION_ICON_SIZE} aria-hidden />;
}

/**
 * 卡片只读镜像的单行条目：图标、「摘要 · 卡片标题」、时间、状态、定位按钮。
 * 没有输入框和作答按钮，只能定位回对话里的原卡处理；原卡找不到时展开摘录。
 */
export function MirrorRow({ question }: { question: KnownThreadQuestion }) {
  const { t } = useTranslation("chat");
  const [gone, setGone] = useState(false);
  const state = mirrorState(question);
  const title = t(mirrorTitleKey(question));
  const summary = dedupeSummary(title, mirrorSummary(question));
  const actionLabel = t(state === MIRROR_STATE.PENDING ? MIRROR_I18N.HANDLE : MIRROR_I18N.LOCATE);
  const locate = () => {
    void revealMirror(question).then((found) => setGone(!found));
  };
  return (
    <div
      className={MIRROR_ROW_WRAP_CLASS}
      data-testid="mirror-row"
      data-question-id={question.id}
      data-state={state}
    >
      <div
        className={MIRROR_ROW_CLASS}
        title={summary ? `${title}${MIRROR_TEXT_SEPARATOR}${summary}` : title}
      >
        <span className={MIRROR_ICON_CLASS}>
          <MirrorIconView icon={mirrorIcon(question)} />
        </span>
        <span className={MIRROR_TEXT_CLASS}>
          {summary}
          <span className={MIRROR_TITLE_CLASS}>
            {summary ? MIRROR_TEXT_SEPARATOR : null}
            {title}
          </span>
        </span>
        <span className={MIRROR_TIME_CLASS}>{formatPeekTimeMs(question.created_at_ms)}</span>
        <StatusTag tone={mirrorTone(state)} title={t(mirrorOutcomeKey(state))}>
          {t(mirrorStateKey(question, state))}
        </StatusTag>
        <button
          type="button"
          className={ARTIFACT_ROW_ACTION_CLASS}
          aria-label={actionLabel}
          title={actionLabel}
          data-testid="mirror-locate"
          onClick={locate}
        >
          <LocateFixed size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
        </button>
      </div>
      {gone ? (
        <div className={MIRROR_GONE_CLASS}>
          <InlineAlert tone="warning" data-testid="mirror-source-gone">
            <p>{t(MIRROR_I18N.SOURCE_GONE)}</p>
            {summary ? <p>{summary}</p> : null}
          </InlineAlert>
        </div>
      ) : null}
    </div>
  );
}
