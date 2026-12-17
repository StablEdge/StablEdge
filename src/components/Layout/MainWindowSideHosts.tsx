/**
 * 主窗口内容区之外常驻的宿主：底部 Git 状态栏、对话搜索弹窗、系统提醒、消息中心副作用、
 * 同事 IM 桥、使用引导浮层、全局对话框。从 `AppLayout.tsx` 拆出（那个文件到了行数基线）。
 *
 * 每个宿主各自一道静默错误边界（前端空值审查 A2）：它们和用户正在看的页面无关，
 * 任何一个渲染出错只记日志、自己消失，不再把整窗拖成错误页。
 */
import type { ReactNode } from "react";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { ERROR_REGION, type ErrorRegion } from "../../app/shell/regionErrorConstants";
import { ConversationSearchModal } from "../../features/conversation-search";
import { TEAM_SHARE_VIEWS } from "../../flavor/teamShareViews";
import { IntroLayoutPrompt, UsageIntroOverlay } from "../../features/usage-intro";
import { SystemReminderHost } from "../../features/system-reminders";
import { TEAM_MESSAGES } from "../../flavor/teamMessages";
import { AppGitStatusBar } from "./AppGitStatusBar";
import { MainWindowDialogHosts } from "./MainWindowDialogHosts";

function SilentRegion({ region, children }: { region: ErrorRegion; children: ReactNode }) {
  return (
    <RegionErrorBoundary region={region} fallback="silent">
      {children}
    </RegionErrorBoundary>
  );
}

export interface MainWindowSideHostsProps {
  /** 搜索结果选中后切回对话页。 */
  onShowChat: () => void;
}

export function MainWindowSideHosts({ onShowChat }: MainWindowSideHostsProps) {
  return (
    <>
      <SilentRegion region={ERROR_REGION.GIT_STATUS_BAR}>
        <AppGitStatusBar />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.CONVERSATION_SEARCH}>
        <ConversationSearchModal onAfterSelect={onShowChat} />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.SYSTEM_REMINDER}>
        <SystemReminderHost />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.MESSAGE_CENTER}>
        {/* Me 下只挂本机提醒（见 flavor/teamMessages.me.ts）。 */}
        <TEAM_MESSAGES.MessageCenterEffects />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.COLLEAGUE_IM_BRIDGE}>
        <TEAM_SHARE_VIEWS.ColleagueImMainWindowBridge />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.USAGE_INTRO}>
        <UsageIntroOverlay />
        <IntroLayoutPrompt />
      </SilentRegion>
      <SilentRegion region={ERROR_REGION.DIALOG_HOSTS}>
        <MainWindowDialogHosts />
      </SilentRegion>
    </>
  );
}
