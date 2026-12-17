/**
 * 系统轮在对话里的样子：与子代理结论送达、跨对话来信同一套 `shared/ui/NoticeStrip` 提示行，
 * 不画用户气泡。能结构化解析的（来信列表、送达条目）沿用各自的提示条；解析不出条目的
 * 退回一条通用来源行，点开看原文，原文为空时只显示来源、不可展开。
 * 定时轮也走这条来源行（只画一条）：标题是定时项标题，补跑的挂「延迟执行」，原文只留要做的事。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PeerMessageView } from "../../../generated/commands";
import type { RenderTurn } from "../../../entities/chat/types";
import { ChatMarkdown } from "../../../components/Chat/ChatMarkdown";
import { NoticeRow, NoticeStrip } from "../../../shared/ui/NoticeStrip";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { PeerMessageBubble } from "../../peer-inbox/PeerMessageBubble";
import { useSegmentMetadataField } from "../../peer-inbox/peerMessages";
import { SubagentWakeNotice } from "../../background-subagents/SubagentWakeNotice";
import { parseSubagentWake } from "../../background-subagents/subagentWakeText";
import { PIN_COUNT_SEPARATOR, PIN_NAME_JOINER } from "./constants";
import { SYSTEM_TURN_SOURCE, systemTurnView, type SystemTurnView } from "./systemTurn";
import { SYSTEM_TURN_LABEL_KEY, SYSTEM_TURN_STYLE } from "./systemTurnStyle";
import {
  firstLine,
  QUESTION_ANSWERS_FIELD,
  questionAnswerHeads,
  SCHEDULE_UNTITLED_KEY,
  scheduledTurnParts,
} from "./systemTurnText";
import { useRepeatedWakeQuestionKeys } from "./useRepeatedWakeQuestionKeys";

type Translate = (key: string, options?: Record<string, unknown>) => string;

interface RowText {
  title: string;
  extra?: ReactNode;
  /** 可展开的原文；缺省时用整段正文。 */
  body?: string;
}

/** 定时轮：标题取定时项标题，补跑的挂「延迟执行」，原文只留要做的事。 */
function scheduleRowText(view: SystemTurnView, t: Translate): RowText {
  const { title, delayed, body } = scheduledTurnParts(view.body);
  return {
    title: title || t(SCHEDULE_UNTITLED_KEY),
    extra: delayed ? <ToneTag tone="warning">{t("thread_schedule.delayed")}</ToneTag> : undefined,
    body,
  };
}

/** 「问题已回答」行的标题：Q-3 · 问题标题，多条时补 +N；引用缺失时取回答首行。 */
function questionRowText(view: SystemTurnView, raw: unknown, t: Translate): RowText {
  const [head, ...rest] = questionAnswerHeads(raw);
  if (!head) return { title: firstLine(view.body) || t("systemTurn.genericTitle") };
  return {
    title: head.title ? `${head.no}${PIN_COUNT_SEPARATOR}${head.title}` : head.no,
    extra: rest.length > 0 ? t("systemTurn.pin.more", { n: rest.length }) : undefined,
  };
}

function rowText(view: SystemTurnView, questionAnswers: unknown, t: Translate): RowText {
  switch (view.source) {
    case SYSTEM_TURN_SOURCE.PEER:
      return { title: t("systemTurn.peerUnknown") };
    case SYSTEM_TURN_SOURCE.SUBAGENT:
      return { title: view.names.join(PIN_NAME_JOINER) || t("systemTurn.subagentUnknown") };
    case SYSTEM_TURN_SOURCE.PLUGIN:
      return { title: t("systemTurn.pluginTitle") };
    case SYSTEM_TURN_SOURCE.QUESTION:
      return questionRowText(view, questionAnswers, t);
    case SYSTEM_TURN_SOURCE.SCHEDULE:
      return scheduleRowText(view, t);
    default:
      return { title: t("systemTurn.genericTitle") };
  }
}

function FallbackSystemRow({
  turn,
  threadId,
  segmentId,
}: {
  turn: RenderTurn;
  threadId?: string | null;
  segmentId?: string;
}) {
  const { t } = useTranslation("chat");
  const questionAnswers = useSegmentMetadataField(threadId, segmentId, QUESTION_ANSWERS_FIELD);
  const view = systemTurnView(turn);
  const style = SYSTEM_TURN_STYLE[view.source];
  const { title, extra, body = view.body } = rowText(view, questionAnswers, t);
  return (
    <NoticeStrip testId="system-turn-notice" segmentId={segmentId}>
      <NoticeRow
        testId={`system-turn-${view.source}`}
        icon={style.icon}
        iconClassName={style.iconClassName}
        tone={style.tone}
        label={t(SYSTEM_TURN_LABEL_KEY[view.source])}
        title={title}
        extra={extra}
        expandLabel={t("bubble.expand")}
        collapseLabel={t("bubble.collapse")}
        body={body ? <ChatMarkdown content={body} /> : undefined}
      />
    </NoticeStrip>
  );
}

export function SystemTurnNotice({
  turn,
  peerMessages,
  threadId,
}: {
  turn: RenderTurn;
  peerMessages: PeerMessageView[];
  threadId?: string | null;
}) {
  const repeated = useRepeatedWakeQuestionKeys(threadId, turn.userSegmentId);
  if (peerMessages.length > 0) {
    return (
      <PeerMessageBubble
        messages={peerMessages}
        segmentId={turn.userSegmentId}
        steered={turn.midRound === true}
      />
    );
  }
  const text = turn.userText ?? "";
  if (parseSubagentWake(text).length > 0) {
    return (
      <SubagentWakeNotice
        text={text}
        segmentId={turn.userSegmentId}
        midRound={turn.midRound}
        omitKeys={repeated}
      />
    );
  }
  return <FallbackSystemRow turn={turn} threadId={threadId} segmentId={turn.userSegmentId} />;
}
