/**
 * 对话里的同事提示条的条目（纯函数，同事三线接口 §8）。
 *
 * 条目有两个来源：
 * - 铃铛里的通知：同事转发、派来的任务、回复、Agent 请求（`share.*`），和我派出的任务被接受、交回、
 *   拒绝（`share.task_status`）。只取未读且没被撤回的，已读状态就是铃铛那一份。
 * - 待接受列表里新来的单：不在铃铛里，只算本次运行期间新到、没被折叠的（和系统通知同一口径）。
 * - 系统通知那一套转进来的提醒（`os-notify/osStripStore`）：窗口在前台、没在看那一处时进这里。
 *
 * 哪类事件进提示条只查统一规则（`collab/colleague-notify`）；命中规则已自动接收的单不进。
 * 这里只产出给界面看的条目，不读对话内容，也不往对话里写任何东西。
 */
import type { IntakeItem, IntakeListing, IssueRecord } from "../../../generated/commands";
import { i18n } from "../../../i18n";
import type { DesktopNotifyTarget } from "../../../platform/notification";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
  type ColleagueNotifyEvent,
} from "../../collab/colleague-notify/notifyRules";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { colleagueInfoOf } from "../../issues/colleague/kindGuards";
import {
  sentTaskNoticeOf,
  TASK_STATUS_NOTIFICATION_KIND,
} from "../../issues/colleague/sentTaskNotice";
import { findSentIssue } from "../../issues/colleague/sentTaskToast";
import { ISSUE_I18N_NS } from "../../issues/constants";
import { COLLEAGUE_SOURCE, INTAKE_SOURCE_KEY_PREFIX } from "../../issues/intake/constants";
import {
  intakeActorLabel,
  intakeHeadline,
  type IntakeTranslate,
} from "../../issues/intake/intakeLogic";
import { isNotifyQuiet } from "../../issues/intake/notifyQuiet";
import { AGENT_INTAKE_SOURCE } from "../../issues/pending/pendingItemConstants";
import { parseHostTime } from "../../notifications/formatShortTime";
import type { OsStripEntry } from "../../os-notify/osStripStore";
import {
  STRIP_ID_PREFIX,
  STRIP_ROW,
  STRIP_STAMP_SEPARATOR,
  STRIP_TARGET,
  type StripRow,
} from "./stripConstants";

export type ColleagueStripTarget =
  /** 同事消息里的一段会话；`ref` 是 share_uuid。 */
  | { kind: typeof STRIP_TARGET.IM; ref: string }
  /** 待办页；`ref` 随 `row`：派任务是 share_uuid，新单是单 id，任务是任务 id。 */
  | { kind: typeof STRIP_TARGET.ISSUES; ref: string; row: StripRow }
  /** 系统通知那一套的提醒；`ref` 是提醒的键，`notify` 是和系统通知同一个点击目标。 */
  | { kind: typeof STRIP_TARGET.NOTICE; ref: string; notify: DesktopNotifyTarget };

export interface ColleagueStripActor {
  /** 拿得到才有。 */
  uuid?: string;
  /** 显示名；拿不到是空串，界面按事件给兜底称呼。 */
  display: string;
}

export interface ColleagueStripItem {
  /** 提示条内唯一：通知是 `n:<通知 id>`，新单是 `intake:<单 id>`。 */
  id: string;
  kind: ColleagueNotifyEvent;
  actor: ColleagueStripActor;
  /** 同事或外部人员写的标题、摘要：只当纯文本显示。 */
  title: string;
  /** 到达时间（毫秒）；拿不到是 0。 */
  at: number;
  target: ColleagueStripTarget;
  /** 来自铃铛通知时的通知 id，标已读用；新单没有。 */
  notificationId?: string;
  /** 到达标记：同一条通知原地更新后会变。关掉提示条之后有没有新的到达按它比。 */
  stamp: string;
}

export interface StripSources {
  /** 铃铛的通知快照（宿主下发，按 unknown 读）。 */
  notifications: readonly unknown[];
  /** 前后两次快照比对出来的、已被对方撤回的通知 id。 */
  neutralized: ReadonlySet<string>;
  /** 本机任务：用来找「我派出的任务」的标题和负责人。 */
  issues: readonly IssueRecord[];
  /** 要进提示条的新单（见 `stripIntakeItems`）。 */
  intake: readonly IntakeItem[];
  /** 系统通知那一套转进来的提醒。 */
  os?: readonly OsStripEntry[];
}

type Loose = Record<string, unknown>;

function asRecord(value: unknown): Loose | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 通知的到达时间：原地更新过用更新时间。 */
function arrivedAt(entry: Loose): number {
  const date = parseHostTime(text(entry.updated_at) || text(entry.created_at));
  return date ? date.getTime() : 0;
}

function notificationStamp(entry: Loose, id: string): string {
  const revision = typeof entry.revision === "number" ? entry.revision : 0;
  return [id, String(revision)].join(STRIP_STAMP_SEPARATOR);
}

/** 派来的任务的标题在 payload.task 里；没有就用通知正文。 */
function taskTitleOf(entry: Loose): string {
  return text(asRecord(asRecord(entry.payload)?.task)?.title);
}

function sentTaskItem(entry: Loose, issues: readonly IssueRecord[]): ColleagueStripItem | null {
  const notice = sentTaskNoticeOf(entry);
  if (!notice || !notice.unread) return null;
  const issue = findSentIssue(issues, notice.shareUuid);
  const info = issue ? colleagueInfoOf(issue) : null;
  const actor: ColleagueStripActor = info?.assigneeUserUuid
    ? { uuid: info.assigneeUserUuid, display: info.assigneeDisplay.trim() }
    : { display: info?.assigneeDisplay.trim() ?? "" };
  return {
    id: `${STRIP_ID_PREFIX.NOTIFICATION}${notice.id}`,
    kind: notice.event,
    actor,
    title: issue ? issue.title : notice.body,
    at: arrivedAt(entry),
    // 本机找不到这条任务时只打开待办页总览。
    target: issue
      ? { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.ISSUE, ref: issue.id }
      : { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.OVERVIEW, ref: notice.shareUuid },
    notificationId: notice.id,
    stamp: notificationStamp(entry, notice.id),
  };
}

function shareItem(entry: Loose, neutralized: boolean): ColleagueStripItem | null {
  const view = TEAM_SHARE.stripEntryOf(entry, neutralized);
  if (!view || view.revoked || !view.unread || !view.shareUuid) return null;
  const kind = view.event;
  if (!kind) return null;
  const isTask = kind === COLLEAGUE_NOTIFY_EVENT.TASK_RECEIVED;
  return {
    id: `${STRIP_ID_PREFIX.NOTIFICATION}${view.id}`,
    kind,
    actor: { display: view.senderName?.trim() ?? "" },
    title: (isTask && taskTitleOf(entry)) || view.summary,
    at: arrivedAt(entry),
    // 派来的任务去待办页「待接受」；转发、回复、Agent 请求去同事消息里的这段会话。
    target: isTask
      ? { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.OFFER, ref: view.shareUuid }
      : { kind: STRIP_TARGET.IM, ref: view.shareUuid },
    notificationId: view.id,
    stamp: notificationStamp(entry, view.id),
  };
}

const issueT: IntakeTranslate = (key, options) => i18n.t(key, { ns: ISSUE_I18N_NS, ...options });

/** 发起人：Agent 提议的写「Agent」，其余走 intakeActorLabel（不显示 ou_xxx 这类内部 id）。 */
function intakeActorDisplay(item: IntakeItem): string {
  if (item.source === AGENT_INTAKE_SOURCE)
    return issueT(`${INTAKE_SOURCE_KEY_PREFIX}${item.source}`);
  return intakeActorLabel(item, issueT).trim();
}

function intakeStripItem(item: IntakeItem): ColleagueStripItem {
  const id = `${STRIP_ID_PREFIX.INTAKE}${item.id}`;
  return {
    id,
    kind: COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW,
    actor: { display: intakeActorDisplay(item) },
    title: intakeHeadline(item),
    at: item.createdAt,
    target: { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.INTAKE, ref: item.id },
    stamp: id,
  };
}

function osStripItem(entry: OsStripEntry): ColleagueStripItem {
  return {
    id: `${STRIP_ID_PREFIX.OS}${entry.key}`,
    kind: entry.kind,
    actor: { display: entry.source.trim() },
    title: entry.text,
    at: entry.at,
    target: { kind: STRIP_TARGET.NOTICE, ref: entry.key, notify: entry.target },
    stamp: `${STRIP_ID_PREFIX.OS}${entry.stamp}`,
  };
}

/**
 * 要进提示条的新单：待处理、没被折叠，并且是 `baseline` 之后才出现、还没在提示条里看过的。
 * `baseline` 是第一次读到列表时已有的待处理单；为 null（还没读到）时一条都不算，免得把积压的单全列出来。
 * 0.4.6 系统通知方案 N1、N2 起不只算外部人员：Agent 提议的、成员和各平台派的也算；同事转发转成的单是用户
 * 自己点的，不算。
 */
export function stripIntakeItems(
  listing: IntakeListing | null,
  baseline: ReadonlySet<string> | null,
  read: ReadonlySet<string>,
): IntakeItem[] {
  if (!listing || !baseline) return [];
  return listing.items.filter(
    (item) =>
      item.state === "pending" &&
      !baseline.has(item.id) &&
      !read.has(item.id) &&
      item.source !== COLLEAGUE_SOURCE &&
      !isNotifyQuiet(item),
  );
}

/** 汇成提示条的条目：按统一规则取舍，时间从新到旧。 */
export function collectStripItems(sources: StripSources): ColleagueStripItem[] {
  const items: ColleagueStripItem[] = [];
  for (const raw of sources.notifications) {
    const entry = asRecord(raw);
    if (!entry) continue;
    // 派任务状态通知只按「我派出的任务」认（催办等不算），不落到转发那一套里去。
    const item =
      entry.kind === TASK_STATUS_NOTIFICATION_KIND
        ? sentTaskItem(entry, sources.issues)
        : shareItem(entry, sources.neutralized.has(text(entry.id)));
    if (item) items.push(item);
  }
  for (const item of sources.intake) items.push(intakeStripItem(item));
  for (const entry of sources.os ?? []) items.push(osStripItem(entry));
  return items
    .filter((item) => colleagueNotifyRule(item.kind).strip)
    .sort((left, right) => right.at - left.at);
}

/** 条目全是铃铛里的同事通知（转发、回复、派活、派出任务的状态）；新单和别的提醒都不算。 */
export function isColleagueOnly(items: readonly ColleagueStripItem[]): boolean {
  return items.every((item) => item.notificationId !== undefined);
}

export function stripStamps(items: readonly ColleagueStripItem[]): string[] {
  return items.map((item) => item.stamp);
}

/**
 * 关掉提示条之后有没有新的到达。`dismissed` 是点 × 那一刻各条目的到达标记；为 null 表示没关过。
 * 新的通知、同一条通知又来了新内容、新的单，都算新到达；之后提示条带着全部未读条目重新出现。
 */
export function hasArrivalSince(
  items: readonly ColleagueStripItem[],
  dismissed: ReadonlySet<string> | null,
): boolean {
  return dismissed === null || items.some((item) => !dismissed.has(item.stamp));
}
