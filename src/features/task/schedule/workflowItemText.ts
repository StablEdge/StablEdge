/**
 * 工作流条目的文案（纯函数，`t` 用 `tasks` namespace）：
 *
 * - 失败 / 超时（run 条）：「卡在第 N 步「节点」：错误」，详情没读到时只写状态；带红色状态标签。
 * - 成功（day 条）：一次时写「用时 … · 结果一句」；多次时写「成功 N 次」。
 * - 节点名用任务中心的节点类型文案（与运行详情页一致），没登记的类型原样显示。
 * - 错误和结果一句是宿主引擎写的带键文案时先经 `runText` 翻译。
 */
import type { ToneTagTone } from "../../../shared/ui/ToneTag";
import { HOUR_MS, MINUTE_MS } from "../../thread-schedule/constants";
import { TASK_NODE_LABEL_KEYS } from "../constants";
import { translateRunText } from "../observability/runText";
import {
  TASK_RUN_STATUS_I18N_PREFIX,
  WORKFLOW_CENTER_I18N_PREFIX,
  WORKFLOW_FAILED_TONE,
} from "./constants";
import {
  WORKFLOW_ITEM_KIND,
  type WorkflowCenterItem,
  type WorkflowCenterRun,
} from "./workflowCenterItems";
import type { WorkflowFailure } from "./workflowFailure";

/** 与消息中心的 `EntryTranslate` 同形，直接传 `useTranslation("tasks")` 的 `t`。 */
export type WorkflowTranslate = (key: string, options?: Record<string, unknown>) => string;

const W = WORKFLOW_CENTER_I18N_PREFIX;
const SECOND_MS = 1000;

export interface WorkflowRunText {
  /** 运行状态（成功 / 失败 / 超时）。 */
  status: string;
  /** 结果：失败卡在哪一步，或成功的结果一句；都没有时同 `status`。 */
  outcome: string;
  /** 用时；没有开始时间也没有时长时为 `null`。 */
  duration: string | null;
  /** 一句话：失败同 `outcome`；成功「用时 … · 结果一句」，没有用时同 `outcome`。 */
  summary: string;
}

export interface WorkflowItemText {
  title: string;
  /** 来源（「工作流」），详情抬头用。 */
  source: string;
  /** 列表行第二行。 */
  summary: string;
  /** 列表行标签：只有 run 条（失败 / 超时）才有。 */
  tag: { tone: ToneTagTone; label: string } | null;
}

/** 「2 分 4 秒」「45 秒」「1 小时 5 分」。 */
export function durationLabel(t: WorkflowTranslate, ms: number): string {
  if (ms < MINUTE_MS) {
    return t(`${W}.duration.seconds`, { s: Math.max(1, Math.round(ms / SECOND_MS)) });
  }
  if (ms < HOUR_MS) {
    const m = Math.floor(ms / MINUTE_MS);
    const s = Math.round((ms % MINUTE_MS) / SECOND_MS);
    return s > 0 ? t(`${W}.duration.minutesSeconds`, { m, s }) : t(`${W}.duration.minutes`, { m });
  }
  const h = Math.floor(ms / HOUR_MS);
  const m = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  return t(`${W}.duration.hoursMinutes`, { h, m });
}

function failureText(t: WorkflowTranslate, failure: WorkflowFailure): string {
  const labelKey = TASK_NODE_LABEL_KEYS[failure.nodeType];
  const node = labelKey ? t(labelKey) : failure.nodeType;
  const error = translateRunText(failure.error, t);
  return error
    ? t(`${W}.summary.failedAtWithError`, { step: failure.step, node, error })
    : t(`${W}.summary.failedAt`, { step: failure.step, node });
}

export function workflowRunText(run: WorkflowCenterRun, t: WorkflowTranslate): WorkflowRunText {
  const status = t(`${TASK_RUN_STATUS_I18N_PREFIX}${run.status}`);
  const failure = run.failed ? (run.detail?.failure ?? null) : null;
  const rawResult = run.failed ? null : (run.detail?.result ?? null);
  const result = rawResult === null ? null : translateRunText(rawResult, t);
  const outcome = failure ? failureText(t, failure) : (result ?? status);
  const duration = run.durationMs === null ? null : durationLabel(t, run.durationMs);
  let summary = outcome;
  if (!run.failed && duration !== null) {
    summary = result
      ? t(`${W}.summary.tookWithResult`, { duration, result })
      : t(`${W}.summary.took`, { duration });
  }
  return { status, outcome, duration, summary };
}

export function workflowItemText(item: WorkflowCenterItem, t: WorkflowTranslate): WorkflowItemText {
  const head = { title: item.title, source: t(`${W}.source`) };
  if (item.kind === WORKFLOW_ITEM_KIND.RUN) {
    const text = workflowRunText(item.run, t);
    const tag: WorkflowItemText["tag"] = { tone: WORKFLOW_FAILED_TONE, label: text.status };
    return { ...head, summary: text.summary, tag };
  }
  const summary =
    item.runs.length === 1
      ? workflowRunText(item.runs[0], t).summary
      : t(`${W}.summary.succeededRuns`, { n: item.runs.length });
  return { ...head, summary, tag: null };
}
