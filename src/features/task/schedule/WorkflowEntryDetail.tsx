/**
 * 消息中心「定时」页签里工作流条目的右侧详情（用户 11-16 定，方案 B）。外观只用消息中心条目的
 * 公用块（`messages/entry-card/EntryCard`，别引消息中心其它文件，免得成环）：
 *
 * - run 条（一次失败 / 超时）：抬头（工作流名 + 结束时间 · 工作流）+ 卡（结果、用时）。
 * - day 条（同一天的成功运行）：抬头 + 卡，每次运行一段（时间 · 状态 / 用时与结果一句），新到旧。
 * - 按钮都是「打开运行记录」（主操作）和「知道了」，两个都把这一条记为看过。
 * - 「打开运行记录」只切页不关浮层：消息中心传 `onOpen` 自己关，这边不引那边的 store，依赖保持单向。
 */
import { useTranslation } from "react-i18next";
import {
  EntryActions,
  EntryButton,
  EntryCard,
  EntryDetailFrame,
  EntryField,
} from "../../messages/entry-card/EntryCard";
import { formatMessageTime } from "../../notifications/formatShortTime";
import {
  TASKS_I18N_NS,
  WORKFLOW_CENTER_ACTION,
  WORKFLOW_CENTER_I18N_PREFIX,
  WORKFLOW_LINE_SEPARATOR,
  type WorkflowCenterAction,
} from "./constants";
import { ackWorkflowItem, openWorkflowItem } from "./workflowCenterActions";
import { WORKFLOW_ITEM_KIND, type WorkflowCenterItem } from "./workflowCenterItems";
import { workflowItemText, workflowRunText, type WorkflowTranslate } from "./workflowItemText";

const W = WORKFLOW_CENTER_I18N_PREFIX;
const ACTIONS: readonly WorkflowCenterAction[] = [
  WORKFLOW_CENTER_ACTION.OPEN_RUNS,
  WORKFLOW_CENTER_ACTION.ACK,
];

function act(
  action: WorkflowCenterAction,
  item: WorkflowCenterItem,
  onOpen: (() => void) | undefined,
): void {
  switch (action) {
    case WORKFLOW_CENTER_ACTION.OPEN_RUNS:
      openWorkflowItem(item);
      onOpen?.();
      return;
    case WORKFLOW_CENTER_ACTION.ACK:
      return ackWorkflowItem(item);
  }
}

function timeLabel(ms: number, now: Date): string {
  return formatMessageTime(new Date(ms), { withTime: true, now });
}

interface ItemFieldsProps {
  item: WorkflowCenterItem;
  now: Date;
  t: WorkflowTranslate;
}

function ItemFields({ item, now, t }: ItemFieldsProps) {
  if (item.kind === WORKFLOW_ITEM_KIND.RUN) {
    const text = workflowRunText(item.run, t);
    return (
      <>
        <EntryField label={t(`${W}.field.result`)} text={text.outcome} />
        <EntryField label={t(`${W}.field.duration`)} text={text.duration} />
      </>
    );
  }
  return (
    <>
      {item.runs.map((run) => {
        const text = workflowRunText(run, t);
        return (
          <EntryField
            key={run.runId}
            label={`${timeLabel(run.finishedAtMs, now)}${WORKFLOW_LINE_SEPARATOR}${text.status}`}
            text={text.summary}
          />
        );
      })}
    </>
  );
}

export interface WorkflowEntryDetailProps {
  item: WorkflowCenterItem;
  /** 算「今天 / 昨天」用的现在（毫秒）；测试可注入。 */
  now?: number;
  /** 点「打开运行记录」、讷求已投出之后调（消息中心传关浮层）；「知道了」不调。 */
  onOpen?: () => void;
}

export function WorkflowEntryDetail({ item, now, onOpen }: WorkflowEntryDetailProps) {
  const { t } = useTranslation(TASKS_I18N_NS);
  const current = new Date(now ?? Date.now());
  const text = workflowItemText(item, t);
  return (
    <EntryDetailFrame
      heading={text.title}
      time={timeLabel(item.timeMs, current)}
      source={text.source}
    >
      <EntryCard>
        <div className="space-y-3" data-workflow-item-id={item.id}>
          <ItemFields item={item} now={current} t={t} />
          <EntryActions>
            {ACTIONS.map((action, index) => (
              <EntryButton
                key={action}
                action={action}
                label={t(`${W}.action.${action}`)}
                primary={index === 0}
                onClick={() => act(action, item, onOpen)}
              />
            ))}
          </EntryActions>
        </div>
      </EntryCard>
    </EntryDetailFrame>
  );
}
