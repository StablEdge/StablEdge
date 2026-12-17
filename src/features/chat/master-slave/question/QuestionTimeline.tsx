import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "../../../../shared/ui/icons";
import { useChatStore } from "../../../../stores/chatStore";
import {
  ARTIFACT_GROUP_HEADING_CLASS,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
} from "../../../agent-outputs/drawerConstants";
import { isMirrorQuestion, type KnownThreadQuestion } from "./questionApi";
import { groupByMasterTurn, type TimelineGroup } from "./timelineModel";
import { QuestionCard } from "./QuestionCard";
import { MirrorRow } from "./MirrorRow";
import { TIMELINE_I18N } from "./mirrorConstants";
import {
  TIMELINE_CHEVRON_CLASS,
  TIMELINE_CHEVRON_COLLAPSED_CLASS,
  TIMELINE_COUNT_CLASS,
  TIMELINE_GROUP_BODY_CLASS,
  TIMELINE_RULE_CLASS,
  TIMELINE_TOGGLE_CLASS,
} from "./mirrorStyles";

interface GroupProps {
  group: TimelineGroup<KnownThreadQuestion>;
  live: boolean;
  expanded: boolean;
  onToggle: () => void;
}

function TimelineGroupView({ group, live, expanded, onToggle }: GroupProps) {
  const { t } = useTranslation("chat");
  const label =
    group.turn === null
      ? t(TIMELINE_I18N.EARLIER)
      : t(live ? TIMELINE_I18N.TURN_LIVE : TIMELINE_I18N.TURN, { n: group.turn });
  return (
    <section data-testid="timeline-group" data-expanded={expanded ? "" : undefined}>
      <h3 className={ARTIFACT_GROUP_HEADING_CLASS}>
        <button
          type="button"
          className={TIMELINE_TOGGLE_CLASS}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <ChevronDown
            size={ARTIFACT_ROW_ACTION_ICON_SIZE}
            className={`${TIMELINE_CHEVRON_CLASS} ${expanded ? "" : TIMELINE_CHEVRON_COLLAPSED_CLASS}`}
          />
          <span className="min-w-0 truncate">{label}</span>
          <span className={TIMELINE_COUNT_CLASS}>
            {t(TIMELINE_I18N.COUNT, { count: group.items.length })}
          </span>
          <span className={TIMELINE_RULE_CLASS} aria-hidden />
        </button>
      </h3>
      {expanded ? (
        <div className={TIMELINE_GROUP_BODY_CLASS}>
          {group.items.map((question) =>
            isMirrorQuestion(question) ? (
              <MirrorRow key={question.id} question={question} />
            ) : (
              <QuestionCard key={question.id} question={question} />
            ),
          )}
        </div>
      ) : null}
    </section>
  );
}

export interface QuestionTimelineProps {
  masterId: string;
  questions: readonly KnownThreadQuestion[];
}

/** 问题与卡片镜像按主对话轮次混排：最新一组在上并展开，其余组默认收起。 */
export function QuestionTimeline({ masterId, questions }: QuestionTimelineProps) {
  const groups = useMemo(() => groupByMasterTurn(questions, masterId), [questions, masterId]);
  const streaming = useChatStore((s) => Boolean(s.streamingByThread[masterId]));
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  return (
    <div data-testid="question-timeline">
      {groups.map((group, index) => {
        const key = String(group.turn);
        const expanded = toggled[key] ?? index === 0;
        return (
          <TimelineGroupView
            key={key}
            group={group}
            live={index === 0 && streaming}
            expanded={expanded}
            onToggle={() => setToggled((prev) => ({ ...prev, [key]: !expanded }))}
          />
        );
      })}
    </div>
  );
}
