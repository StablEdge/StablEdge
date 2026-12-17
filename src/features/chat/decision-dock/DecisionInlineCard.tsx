import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AskQuestionCard, ToolPermissionCard } from "../../../components/Chat/chatCards";
import type { ChatSegment } from "../../../entities/chat/types";
import { findSegmentById } from "../../../entities/chat/segmentLookup";
import { useChatStore } from "../../../stores/chatStore";
import { askQuestionPart, toolPermissionPart } from "../../../stores/renderTurnsMetaParts";
import { DOCK_BUTTON } from "../dock-chips/constants";
import {
  isWaitingDecisionSegment,
  type PendingDecision,
} from "../decision-card/pendingDecisionModel";
import { forwardExpiredPart, isSecretAskPart } from "../expired-answer/forwardExpiredAnswer";
import { MIRROR_SEG } from "../master-slave/question/mirrorConstants";
import { findMirrorSegment } from "../master-slave/question/mirrorReveal";
import type { KnownThreadQuestion } from "../master-slave/question/questionApi";

import { DECISION_DOCK_I18N, DECISION_DOCK_TEST_ID } from "./constants";
import { dismissStaleQuestion } from "./dismissStaleQuestion";

const EMPTY_SEGMENTS: readonly ChatSegment[] = [];

/** 实时流优先，其次历史页（与「待确认」的统计口径一致）。 */
function useSegment(threadId: string, segmentId: string): ChatSegment | null {
  return useChatStore(
    (s) =>
      findSegmentById(s.segmentsByThread[threadId] ?? EMPTY_SEGMENTS, segmentId) ??
      findSegmentById(s.renderPagesByThread?.[threadId]?.segments ?? EMPTY_SEGMENTS, segmentId) ??
      null,
  );
}

/**
 * 提问卡原样搬进泡泡作答，提交走和对话里同一条链路。
 * 那一轮已经不在跑（崩溃重启后的空壳）：卡片按失效显示，回答作为新消息发出；
 * 密钥类不能转发，只给「移除」。
 */
function AskSegmentCard({ threadId, segment }: { threadId: string; segment: ChatSegment }) {
  const { t } = useTranslation("chat");
  const streaming = useChatStore((s) => Boolean(s.streamingByThread[threadId]));
  const submit = useChatStore((s) => s.submitQuestionAnswer);
  const part = askQuestionPart(segment);
  if (part.type !== "ask_question") return null;
  const stale = !streaming;
  const secret = isSecretAskPart(part);
  return (
    <div className="flex flex-col gap-1">
      <AskQuestionCard
        questionId={part.questionId}
        question={part.question}
        options={part.options}
        allowMultiple={part.allowMultiple}
        questions={part.questions}
        answer={part.answer}
        answerExpired={part.answerExpired || stale}
        answerForwarded={part.answerForwarded}
        canForwardExpired={!secret}
        timeoutSeconds={part.timeoutSeconds}
        timeoutCategory={part.timeoutCategory}
        source={part.source}
        onSubmit={(questionId, answer) =>
          void submit(questionId, answer, threadId, () =>
            forwardExpiredPart(part, threadId, answer, t),
          )
        }
      />
      {stale && secret && (
        <div className="flex justify-end px-1 pb-1">
          <button
            type="button"
            data-testid={DECISION_DOCK_TEST_ID.REMOVE}
            className={DOCK_BUTTON.secondary}
            onClick={() => void dismissStaleQuestion(threadId, segment.id, part.questionId)}
          >
            {t(DECISION_DOCK_I18N.REMOVE)}
          </button>
        </div>
      )}
    </div>
  );
}

function PermissionSegmentCard({ threadId, segment }: { threadId: string; segment: ChatSegment }) {
  const approve = useChatStore((s) => s.submitToolApproval);
  const part = toolPermissionPart(segment);
  if (part.type !== "tool_permission") return null;
  const { type: _type, seqNo: _seqNo, anchorSegmentId: _anchor, ...card } = part;
  return (
    <ToolPermissionCard
      {...card}
      onApprove={(approved, scope) =>
        void approve(card.approvalId, approved, card.toolName, scope, threadId)
      }
    />
  );
}

/** 不能在这里答的（待确定表里的普通问题、找不到原段）：只给摘要，靠表头定位过去。 */
function ElsewhereNote({ decision }: { decision: PendingDecision | null }) {
  const { t } = useTranslation("chat");
  const label = decision
    ? decision.label.kind === "key"
      ? t(decision.label.key)
      : decision.label.text
    : "";
  return (
    <p
      data-testid={DECISION_DOCK_TEST_ID.ELSEWHERE}
      className="px-1.5 py-1 text-caption text-fg-secondary"
    >
      <span className="font-medium text-fg">{label}</span>
      {decision?.summary ? <span className="ml-1.5">{decision.summary}</span> : null}
    </p>
  );
}

/** 主对话待确定表里的卡片镜像：原卡所在对话已加载时找到原段，同样就地作答。 */
function useMirrorSegment(question: KnownThreadQuestion): ChatSegment | null {
  const threadId = question.source_thread_id;
  const live = useChatStore((s) => s.segmentsByThread[threadId] ?? EMPTY_SEGMENTS);
  const paged = useChatStore((s) => s.renderPagesByThread?.[threadId]?.segments ?? EMPTY_SEGMENTS);
  return useMemo(
    () => findMirrorSegment(live, question) ?? findMirrorSegment(paged, question),
    [live, paged, question],
  );
}

function MirrorCard({
  decision,
  question,
}: {
  decision: PendingDecision;
  question: KnownThreadQuestion;
}) {
  const segment = useMirrorSegment(question);
  return (
    <ResolvedCard decision={decision} threadId={question.source_thread_id} segment={segment} />
  );
}

function SegmentCard({
  decision,
  threadId,
  segmentId,
}: {
  decision: PendingDecision;
  threadId: string;
  segmentId: string;
}) {
  const segment = useSegment(threadId, segmentId);
  return <ResolvedCard decision={decision} threadId={threadId} segment={segment} />;
}

/** 找到的是还在等的提问卡 / 确认卡就放整张卡，否则只给摘要。 */
function ResolvedCard({
  decision,
  threadId,
  segment,
}: {
  decision: PendingDecision;
  threadId: string;
  segment: ChatSegment | null;
}) {
  if (!segment || !isWaitingDecisionSegment(segment)) return <ElsewhereNote decision={decision} />;
  if (segment.segType === MIRROR_SEG.ASK) {
    return <AskSegmentCard threadId={threadId} segment={segment} />;
  }
  if (segment.segType === MIRROR_SEG.PERMISSION) {
    return <PermissionSegmentCard threadId={threadId} segment={segment} />;
  }
  return <ElsewhereNote decision={decision} />;
}

/**
 * 泡泡正文：当前这一件。本对话消息流里的卡、主对话里原卡已加载的镜像就地作答；
 * 待确定表里的普通问题和找不到原卡的，只给摘要，靠表头「在对话中查看」过去。
 */
export function DecisionInlineCard({ decision }: { decision: PendingDecision | null }) {
  const target = decision?.target;
  if (!decision || !target) return <ElsewhereNote decision={decision} />;
  if (target.kind === "segment") {
    return (
      <SegmentCard decision={decision} threadId={target.threadId} segmentId={target.segmentId} />
    );
  }
  if (target.kind === "mirror") {
    return <MirrorCard decision={decision} question={target.question} />;
  }
  return <ElsewhereNote decision={decision} />;
}
