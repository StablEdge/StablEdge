import { AlertTriangle, Bell, ChevronRight, Info, ListPlus, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ISSUE_I18N_NS } from "../issues/constants";
import { draftFromReminder } from "../issues/issueDraft";
import { useIssueDraftRequestStore } from "../issues/issueDraftRequestStore";
import { isConvertibleReminder } from "../issues/issueReminders";
import {
  useSystemReminderStore,
  type SystemReminder,
  type SystemReminderTone,
} from "./systemReminderStore";

const TONE_CLASS: Record<SystemReminderTone, string> = {
  info: "bg-info-soft text-info",
  warning: "bg-warning-soft text-warning",
  critical: "bg-danger-soft text-danger",
};

/**
 * 提醒栈的上沿：标题栏（h-9 = 2.25rem）+ 面板标题头（--pane-header-height）之下再留 0.5rem。
 * 原来是 top-12，压在靠侧栏那块面板的标签栏上，标签和「历史 / 新建」都点不到（P-046）。
 */
export const SYSTEM_REMINDER_STACK_TOP =
  "calc(2.25rem + var(--pane-header-height, calc(2.75rem + 1px)) + 0.5rem)";

function ReminderIcon({ tone }: { tone: SystemReminderTone }) {
  if (tone === "critical") return <AlertTriangle size={17} />;
  if (tone === "warning") return <Bell size={17} />;
  return <Info size={17} />;
}

/** 「转成任务」：带着标题和正文去新建任务；同一条提醒转过的话，宿主会拒绝并给出已有任务。 */
function convertToIssue(reminder: SystemReminder) {
  useIssueDraftRequestStore.getState().request(draftFromReminder(reminder));
}

/**
 * 主窗口左上角的非模态提醒栈。
 *
 * 自动关闭由发布方的 `autoDismissMs` 决定并在 store 里计时，本组件不持有计时器——
 * 提醒的存活时长不该取决于这个宿主有没有被挂载。
 *
 * 白名单里的提醒（见 `issueReminders.ts`）在操作区多一个「转成任务」，与整条点击分开，
 * 所以外层是容器而不是按钮，避免按钮里嵌按钮。
 *
 * 每张卡右上角有一个关闭按钮（P-041）：悬停或键盘聚焦时显示，只关掉提醒、不执行它的动作——
 * 常驻提醒（内存偏高、更新可用等）不该只有「点了就执行」这一条路。
 */
export function SystemReminderHost() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const reminders = useSystemReminderStore((state) => state.reminders);
  const activate = useSystemReminderStore((state) => state.activate);
  const dismiss = useSystemReminderStore((state) => state.dismiss);

  if (reminders.length === 0) return null;

  return (
    <aside
      aria-label="System reminders"
      className="pointer-events-none fixed left-4 z-[55] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      style={{ top: SYSTEM_REMINDER_STACK_TOP }}
    >
      {reminders.map((reminder) => (
        <div
          key={reminder.id}
          className="group pointer-events-auto flex w-full items-start rounded-2xl bg-surface shadow-lg transition-colors hover:bg-surface-hover"
        >
          <button
            type="button"
            data-testid={`system-reminder-${reminder.id}`}
            onClick={() => void activate(reminder.id)}
            className="flex min-w-0 flex-1 items-start gap-3 p-4 text-left focus:outline-none"
          >
            <span
              className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${TONE_CLASS[reminder.tone]}`}
            >
              <ReminderIcon tone={reminder.tone} />
            </span>
            <span className="min-w-0 flex-1 pt-0.5">
              <span className="block text-body font-medium text-fg-secondary">
                {reminder.title}
              </span>
              {reminder.message ? (
                <span className="mt-1 block text-caption leading-relaxed text-fg-muted">
                  {reminder.message}
                </span>
              ) : null}
            </span>
            <ChevronRight
              size={16}
              className="mt-2.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted"
            />
          </button>
          <div className="m-2 flex shrink-0 items-center gap-0.5">
            {isConvertibleReminder(reminder.id) && (
              <button
                type="button"
                data-testid={`system-reminder-to-issue-${reminder.id}`}
                onClick={() => convertToIssue(reminder)}
                aria-label={t("issues.reminder.convert")}
                title={t("issues.reminder.convert")}
                className="flex size-8 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-surface hover:text-fg"
              >
                <ListPlus size={16} />
              </button>
            )}
            <button
              type="button"
              data-testid={`system-reminder-dismiss-${reminder.id}`}
              onClick={() => dismiss(reminder.id)}
              aria-label={t("issues.reminder.dismiss")}
              title={t("issues.reminder.dismiss")}
              className="flex size-8 items-center justify-center rounded-lg text-fg-subtle opacity-0 transition-colors hover:bg-surface hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      ))}
    </aside>
  );
}
