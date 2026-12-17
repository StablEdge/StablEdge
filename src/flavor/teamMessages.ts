/**
 * 团队版专有模块表·消息中心：StablEdge Me 的实现（消息中心整剥，标题栏「消息」入口隐藏）。
 * me 档构建时 vite.config.ts 把 `flavor/teamMessages` 指到这里，导出开源树时替换 `teamMessages.ts`。
 *
 * 常驻副作用只留本机提醒：
 * - `useOsNotifyEffects`：待办新到、逾期汇总、待答、渠道、定时与一轮完成的前台轻提示，以及系统通知点击；
 * - `useIssueNotifyEffects`：点逾期 / 待办类系统通知时打开待办页并选中任务（同事派单那部分在 Me 没有数据，
 *   不会触发；D12c 拆同事待办时一并拆开）。
 * 用例见 `teamMessages.me.test.tsx`。
 */
import { useIssueNotifyEffects } from "../features/issues/useIssueNotifyEffects";
import { useOsNotifyEffects } from "../features/os-notify/useOsNotifyEffects";
import type { TeamMessages } from "./teamTables.types";

const Nothing = () => null;

function LocalReminderEffects() {
  useOsNotifyEffects();
  useIssueNotifyEffects();
  return null;
}

export const TEAM_MESSAGES = {
  MessageCenter: Nothing,
  MessageCenterEffects: LocalReminderEffects,
  ContentAuditComposerLine: Nothing,
  ContentAuditSettingsSection: Nothing,
} satisfies TeamMessages;
