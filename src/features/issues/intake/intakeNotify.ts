/**
 * 待接受里来新单时提醒：原先只提醒名单里的外部人员（Q332），0.4.6 系统通知方案（用户 12-01）起 Agent
 * 提议的、成员和各平台派来的也提醒（N1、N2），折叠的外部单和同事转发转成的单仍不提醒。怎么提醒（系统通知
 * 还是应用内、合并件数）见 `os-notify/todoNewReminder.ts`。不替用户点开这条单，更不替用户接受。
 *
 * 判定是纯函数：拿上一次见过的待处理 id 集合，找出这次新出现的单。第一次读到列表（或换了账号）
 * 只记下集合、不弹，免得启动时把积压的单全弹一遍。
 *
 * 命中规则、宿主已经自动接收的单不算「新的待处理」，不弹上面那种通知；另弹一条信息类的「已自动接收
 * N 个任务」，只告知、不催处理（用户 11-19 定）。同一次读到的几条合成一条通知。
 *
 * 弹不弹、算哪一类、是否只在后台弹，都按统一规则（`collab/colleague-notify`）。
 */
import type { IntakeItem, IntakeListing } from "../../../generated/commands";
import { i18n } from "../../../i18n";
import { sendBackgroundNotification } from "../../../platform/notification";
import { issueNotifyTarget } from "../../collab/colleague-notify/issueNotifyTarget";
import {
  COLLEAGUE_NOTIFY_EVENT,
  colleagueNotifyRule,
} from "../../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../../collab/colleague-notify/toastOptions";
import { ISSUE_I18N_NS } from "../constants";
import { isRecentAutoAccepted } from "../pending/autoAccepted";
import { COLLEAGUE_SOURCE } from "./constants";
import { intakeActorLabel, intakeHeadline, type IntakeTranslate } from "./intakeLogic";
import { isNotifyQuiet } from "./notifyQuiet";

export const INTAKE_NOTIFY_BODY_KEY = "issues.intake.notify.body";
export const intakeNotifyDedupeKey = (id: string) => `intake:${id}`;

export const INTAKE_AUTO_NOTIFY_TITLE_KEY = "issues.intake.notify.autoAccepted";
/** 「已自动接收」通知的正文最多列几条，其余只体现在标题的件数里。 */
export const INTAKE_AUTO_NOTIFY_BODY_MAX = 3;
const BODY_LINE_BREAK = "\n";
const ID_SEPARATOR = ",";
/** 同一批自动接收的单在多个窗口里算出同一个键，宿主只弹一次。 */
export const intakeAutoNotifyDedupeKey = (ids: readonly string[]) =>
  `intake-auto:${[...ids].sort().join(ID_SEPARATOR)}`;

export const issueT: IntakeTranslate = (key, options) =>
  i18n.t(key, { ns: ISSUE_I18N_NS, ...options });

/** 发起人走 intakeActorLabel：飞书这类没有显示名的来源显示「飞书用户」，不把 ou_xxx 弹到系统通知里。 */
export function intakeNotifyLine(item: IntakeItem): string {
  return i18n.t(INTAKE_NOTIFY_BODY_KEY, {
    ns: ISSUE_I18N_NS,
    actor: intakeActorLabel(item, issueT),
    title: intakeHeadline(item),
  });
}

export function pendingIds(listing: IntakeListing): Set<string> {
  return new Set(listing.items.filter((item) => item.state === "pending").map((item) => item.id));
}

/**
 * 这次新出现、要提醒的单；`seen` 为 null（第一次读到）时一条都不算。和提示条的 `stripIntakeItems`
 * 同一口径：待处理、没被折叠、不是同事转发转成的。
 */
export function freshPendingItems(
  seen: ReadonlySet<string> | null,
  listing: IntakeListing,
): IntakeItem[] {
  if (!seen) return [];
  return listing.items.filter(
    (item) =>
      item.state === "pending" &&
      !seen.has(item.id) &&
      item.source !== COLLEAGUE_SOURCE &&
      !isNotifyQuiet(item),
  );
}

type FreshPendingHandler = (items: readonly IntakeItem[]) => void;
let freshPendingHandler: FreshPendingHandler | null = null;

/**
 * 新单怎么提醒由 `os-notify` 决定（系统通知、提示条或轻提示），它挂载时登记处理函数；store 这边只认出
 * 新单，不直接依赖 `os-notify`（那边要读对话和页面状态，反向引用会成环）。返回撤销登记的函数。
 */
export function setFreshPendingHandler(handler: FreshPendingHandler): () => void {
  freshPendingHandler = handler;
  return () => {
    if (freshPendingHandler === handler) freshPendingHandler = null;
  };
}

export function emitFreshPending(items: readonly IntakeItem[]): void {
  if (items.length > 0) freshPendingHandler?.(items);
}

/**
 * 这次新出现的自动接收的单；`seen` 为 null（第一次读到）时一条都不算。只算还在保留期内、没被折叠的，
 * 和列表「已自动接收」子段列的是同一批（`recentAutoAccepted`），通知里说的单在列表里都找得到。
 */
export function freshAutoAccepted(
  seen: ReadonlySet<string> | null,
  items: readonly IntakeItem[],
  now: number,
): IntakeItem[] {
  if (!seen) return [];
  return items.filter(
    (item) => !seen.has(item.id) && isRecentAutoAccepted(item, now) && !isNotifyQuiet(item),
  );
}

/** 几条合成一条「已自动接收 N 个任务」；只有一条且已建成任务时，点击通知打开待办页的这条任务。 */
export function notifyAutoAccepted(items: readonly IntakeItem[]): void {
  const event = COLLEAGUE_NOTIFY_EVENT.INTAKE_AUTO_ACCEPTED;
  if (items.length === 0 || !colleagueNotifyRule(event).toast) return;
  const onlyIssueId = items.length === 1 ? items[0]?.issueId : null;
  sendBackgroundNotification(
    i18n.t(INTAKE_AUTO_NOTIFY_TITLE_KEY, { ns: ISSUE_I18N_NS, count: items.length }),
    items.slice(0, INTAKE_AUTO_NOTIFY_BODY_MAX).map(intakeNotifyLine).join(BODY_LINE_BREAK),
    onlyIssueId ? issueNotifyTarget(onlyIssueId) : undefined,
    colleagueToastOptions(event, {
      dedupeKey: intakeAutoNotifyDedupeKey(items.map((item) => item.id)),
    }),
  );
}
