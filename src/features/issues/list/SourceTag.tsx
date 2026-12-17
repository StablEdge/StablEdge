/**
 * 来源小标签（v3 第二节）：图标 + 来源名（见 `sourceLabel.ts`），待接入另带发起人；同事派来待接受的任务
 *（Q-135）带派发人，旁边另有黄色「待接受」；已自动接收的单旁边是绿色「已自动接收」。有可回去的来源链接时可点：
 * 网页用系统浏览器打开，消息中心会话回到原消息。标签画在列表行的按钮里，所以用 `role="link"`
 * 的 span 并拦住冒泡，点标签不会同时打开详情。被拒绝退回的任务（并在「待接受」组）标红色「被拒绝 · 拒绝的同事」。
 * 图标见 `SourceIcon`（待办历史，界面稿 5：渠道用现有品牌图，自家来源用折纸燕子）。
 */
import type { KeyboardEvent, MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { DECIDED_BY } from "../../../entities/issues/extSource";
import type { IntakeItem } from "../../../generated/commands";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { declinedBackDetail } from "../colleague/assignerStatus";
import { ASSIGNEE_KEY, COLLEAGUE_TASK_STATUS } from "../colleague/taskActionConstants";
import { ISSUE_I18N_NS } from "../constants";
import { SUGGESTION_TONE } from "../intake/constants";
import { ExternalActorTag } from "../intake/ExternalActorTag";
import { ExtIntakeTags } from "./ExtIntakeTags";
import { useIntakeActor } from "../intake/useIntakeActor";
import { AUTO_ACCEPTED_KEY } from "./autoAcceptedConstants";
import { ISSUE_LIST_I18N_PREFIX } from "./constants";
import {
  HIDDEN_SOURCE_TAGS,
  SOURCE_TAG_ACTIVATE_KEYS,
  SOURCE_TAG_LINK_CLASS,
  SOURCE_TAG_TONE,
} from "./filterConstants";
import { isAutoAcceptedRow, type IssueListRow } from "./groupRows";
import { sourceTagOf } from "./issueFilter";
import { SourceIcon } from "./SourceIcon";
import { sourceLabelKey } from "./sourceLabel";
import { openSourceLink, sourceLinkTarget } from "./sourceLinkTarget";

const P = ISSUE_LIST_I18N_PREFIX;
/** 被拒绝退回的任务行上的红色标签（与派来 / 请求 / 加入待办同一族）。 */
const DECLINED_BACK_TAG_KEY = `${P}.source.declinedBack`;

function IntakeActorName({ item }: { item: IntakeItem }) {
  const actor = useIntakeActor(item);
  return <>{actor.name}</>;
}

function AgentOriginName({ threadId }: { threadId: string }) {
  const origin = usePeerThreadName(threadId);
  return <>{origin.name}</>;
}

function IntakeWho({ item }: { item: IntakeItem }) {
  return item.agent ? (
    <AgentOriginName threadId={item.agent.originThreadId} />
  ) : (
    <IntakeActorName item={item} />
  );
}

/**
 * 待接入行在来源旁另标已处理状态或研判建议（D1a 原有的待接入标签，换成来源标签后保留）；
 * 列在「已自动接收」子段的单标绿色「已自动接收」。
 */
function IntakeStateTag({ item, autoAccepted }: { item: IntakeItem; autoAccepted: boolean }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (autoAccepted) return <ToneTag tone="success">{t(AUTO_ACCEPTED_KEY.tag)}</ToneTag>;
  if (item.decidedBy === DECIDED_BY.HOST) return null; // 宏主收起的行由 ExtIntakeTags 标原因
  if (item.state !== "pending") {
    return <ToneTag tone="neutral">{t(`issues.intake.state.${item.state}`)}</ToneTag>;
  }
  if (item.agent) return null;
  return (
    <ToneTag tone={SUGGESTION_TONE[item.suggestion]}>
      {t(`issues.intake.suggestion.${item.suggestion}`)}
    </ToneTag>
  );
}

export interface SourceTagProps {
  row: IssueListRow;
}

/** 被拒绝退回的任务：红色「被拒绝」，带出名字时后面跟拒绝的同事（写法同待接入标签里的发起人）。 */
function DeclinedBackTag({ row }: SourceTagProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const detail = row.kind === "issue" ? declinedBackDetail(row.issue) : null;
  if (!detail) return null;
  return (
    <ToneTag tone="danger">
      {t(DECLINED_BACK_TAG_KEY)}
      {detail.name && <span className="ml-1 font-normal">· {detail.name}</span>}
    </ToneTag>
  );
}

/** 列表行标题旁的来源插槽：来源标签，待接入另带状态 / 建议标签。 */
export function RowSourceTags({ row }: SourceTagProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5">
      <SourceTag row={row} />
      <DeclinedBackTag row={row} />
      {row.kind === "intake" && <ExternalActorTag subject={row.item} />}
      {row.kind === "intake" && <ExtIntakeTags item={row.item} />}
      {row.kind === "intake" && (
        <IntakeStateTag item={row.item} autoAccepted={isAutoAcceptedRow(row)} />
      )}
      {row.kind === "offer" && (
        <ToneTag tone="warning">
          {t(`${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_TASK_STATUS.pending}`)}
        </ToneTag>
      )}
    </span>
  );
}

export function SourceTag({ row }: SourceTagProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const key = sourceTagOf(row.source);
  if (!key || HIDDEN_SOURCE_TAGS.includes(key)) return null;
  const link = sourceLinkTarget(row.sourceLink) ? row.sourceLink : null;
  const label = (
    <>
      <SourceIcon tag={key} />
      {t(sourceLabelKey(row, key))}
      {row.kind === "intake" && (
        <span className="ml-1 truncate font-normal">
          · <IntakeWho item={row.item} />
        </span>
      )}
      {row.kind === "offer" && row.offer.assignerName && (
        <span className="ml-1 truncate font-normal">· {row.offer.assignerName}</span>
      )}
    </>
  );
  if (!link) {
    return (
      <ToneTag tone={SOURCE_TAG_TONE[key]} className="min-w-0">
        {label}
      </ToneTag>
    );
  }
  const open = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    openSourceLink(link);
  };
  return (
    <span
      role="link"
      tabIndex={0}
      data-testid="source-tag-link"
      title={t(`${P}.source.open`)}
      onClick={open}
      onKeyDown={(event) => {
        if (SOURCE_TAG_ACTIVATE_KEYS.includes(event.key)) open(event);
      }}
      className={`inline-flex min-w-0 shrink-0 ${SOURCE_TAG_LINK_CLASS}`}
    >
      <ToneTag tone={SOURCE_TAG_TONE[key]} className="min-w-0">
        {label}
      </ToneTag>
    </span>
  );
}
