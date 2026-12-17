/**
 * 按统一规则（`notifyRules.ts`）生成系统通知的发送参数。同事转发、派出任务的状态变化、待接入都用
 * 这里，不各自拼 `kind` 和 `backgroundOnly`。
 */
import { DESKTOP_NOTIFY_KIND, type DesktopNotifyOptions } from "../../../platform/notification";
import { actionRequiredOptions } from "../../desktop-notification/actionRequiredOptions";
import {
  COLLEAGUE_TOAST_BACKGROUND_ONLY,
  colleagueNotifyRule,
  type ColleagueNotifyEvent,
} from "./notifyRules";

export interface ColleagueToastIdentity {
  /** 同一事件的去重键：多个窗口各自上报时宿主只弹一次。 */
  dedupeKey: string;
  /** 通知中心里的标识，之后要撤回就必须给；等用户处理的通知没有它就按信息类发。 */
  tag?: string;
}

export type ColleagueToastOptions = DesktopNotifyOptions & { dedupeKey: string };

export function colleagueToastOptions(
  event: ColleagueNotifyEvent,
  identity: ColleagueToastIdentity,
): ColleagueToastOptions {
  const { tag, dedupeKey } = identity;
  const rule = colleagueNotifyRule(event);
  const base =
    rule.actionRequired && tag
      ? actionRequiredOptions(tag)
      : { kind: DESKTOP_NOTIFY_KIND.INFO, ...(tag ? { tag } : {}) };
  return {
    ...base,
    dedupeKey,
    backgroundOnly: COLLEAGUE_TOAST_BACKGROUND_ONLY,
    topic: rule.topic,
  };
}
