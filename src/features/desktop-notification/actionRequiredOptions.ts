import { i18n } from "../../i18n";
import { DESKTOP_NOTIFY_KIND, type DesktopNotifyOptions } from "../../platform/notification";

export type ThreadNotifyKind = Pick<
  DesktopNotifyOptions,
  "kind" | "tag" | "viewLabel" | "dismissLabel"
>;

export const INFO_NOTIFY_KIND: ThreadNotifyKind = { kind: DESKTOP_NOTIFY_KIND.INFO };

const VIEW_FALLBACK = "View";
const DISMISS_FALLBACK = "Dismiss";

/** 等用户处理的通知：Windows 上常驻，带「查看」「关闭」；处理后按同一 tag 撤回。 */
export function actionRequiredOptions(tag: string): ThreadNotifyKind {
  return {
    kind: DESKTOP_NOTIFY_KIND.ACTION_REQUIRED,
    tag,
    viewLabel:
      i18n.t("notify.action.view", { ns: "chat", defaultValue: VIEW_FALLBACK }) || VIEW_FALLBACK,
    dismissLabel:
      i18n.t("notify.action.dismiss", { ns: "chat", defaultValue: DISMISS_FALLBACK }) ||
      DISMISS_FALLBACK,
  };
}
