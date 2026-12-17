import { TEAM_MESSAGES } from "../../flavor/teamMessages";
import { AssistantOrbButton } from "./AssistantOrbButton";
import { WorkspaceLayoutPresetControls } from "../../features/chat-workspace";
import {
  USAGE_INTRO_TARGET_LAYOUT_MENU,
  USAGE_INTRO_TARGET_TITLEBAR_ACTIONS,
} from "../../features/usage-intro";
import { AppDivider } from "../../shared/ui/AppDivider";
import { UpdateReadyTitlebarButton } from "../../features/updates/UpdateReadyTitlebarButton";
import type { SidebarTab } from "./layoutPrefs";

export interface TitlebarRightActionsProps {
  activeTab: SidebarTab;
  /** 「岛」球体：把主窗口变形为桌面小球（见 `features/island`）。缺省 = 非主窗口，不显示岛入口。 */
  onEnterIsland?: () => void;
}

/**
 * 标题栏右侧动作区：岛入口、「消息」（通知 + 同事转发 + 版本说明，待办和定时也并在里面），以及仅对话页出现的布局下拉。
 * 「新建窗口」已收进左侧「文件」菜单（0.4.6，`features/file-menu`）。
 * StablEdge Me 没有「消息」（整块剥掉，见 `flavor/teamMessages.me.ts`）。
 * 非主窗口没有岛。「待办」「定时」按钮已去掉（用户 11-15 定）：这两类的件数合进「消息」按钮的红色数字角标
 * （11-23 用户改，原为小圆点）；
 * 定时的暂停 / 恢复 / 取消在侧栏「自动化节点」。
 * 最左边的「更新已就绪」只在新版安装包后台下好之后出现，平时不占位置。
 *
 * 布局相关的开关（各栏显隐、预设、编辑布局）无论窗口是否最大化都收在同一个下拉里，
 * 一行一项：最大化与窗口化看到的是同一套入口，不再因窗口宽度切换两种形态。
 * 产物入口已移到对话区内（问题提纲上方）。
 */
export function TitlebarRightActions({ activeTab, onEnterIsland }: TitlebarRightActionsProps) {
  return (
    <div
      data-usage-intro-target={USAGE_INTRO_TARGET_TITLEBAR_ACTIONS}
      data-window-control="true"
      className="flex h-7 min-w-0 items-center"
    >
      <div className="flex items-center gap-1">
        <UpdateReadyTitlebarButton />
        {onEnterIsland && <AssistantOrbButton onActivate={onEnterIsland} />}
        <TEAM_MESSAGES.MessageCenter />
      </div>
      {activeTab === "chat" && (
        <>
          <AppDivider orientation="vertical" wrapperClassName="mx-1.5 flex h-7 items-center py-1" />
          {/* 导览「打开项目文件」一步高亮这里：各栏显隐都在这个下拉里。 */}
          <div
            data-usage-intro-target={USAGE_INTRO_TARGET_LAYOUT_MENU}
            className="flex h-7 items-center"
          >
            <WorkspaceLayoutPresetControls />
          </div>
        </>
      )}
    </div>
  );
}
