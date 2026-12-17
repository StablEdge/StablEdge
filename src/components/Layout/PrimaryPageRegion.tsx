import { useState } from "react";
import { KBPanel } from "../KnowledgeBase/KBPanel";
import { AbilityCenter } from "../Skills/SkillStore";
import { SettingsPage, type SettingsTab } from "../../features/settings";
import { HelpPage } from "../Help/HelpPage";
import { TaskPanel } from "../../features/task/TaskPanel";
import { AgentTeamPage } from "../../features/agent-team";
import { IssuesPage } from "../../features/issues/IssuesPage";
import { RemoteControlPage } from "../../features/remote-control/RemoteControlPage";
import { PluginPageOutlet } from "../../features/plugin-pages";
import { PageIntro, hasSeenPageIntro, introKindForTab } from "../../features/page-intro";
import { pageTourIdForTab, usePageTourAutoStart } from "../../features/usage-intro";
import { useReportNotifyPage } from "../../features/os-notify/notifyPlaces";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { RegionErrorPanel } from "../../app/shell/RegionErrorPanel";
import { ERROR_REGION } from "../../app/shell/regionErrorConstants";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_ACTIVE_PAGE, type SidebarTab } from "./layoutPrefs";

export interface PrimaryPageRegionProps {
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
  settingsTab: SettingsTab;
  setSettingsTab: (tab: SettingsTab) => void;
}

/**
 * 对话以外的一级页容器：知识库、能力、任务、团队、远程控制、插件整页、设置、帮助。
 * 对话工作区走 keep-alive，不在这里；这里的页面切走即卸载。
 * 当前页报给新增提醒：正停在待办页、远端控制页时不再提醒那一类。
 *
 * 页面自己一道错误边界（和对话工作区分开）：某一页渲染出错只坏这一页，切页、切设置分页自动复位；
 * 出错时把持久化的当前页改回「对话」，免得重启后又直接落回崩溃的页。
 */
function rememberChatAsActivePage() {
  useUiPreferences.getState().set(PREF_KEY_ACTIVE_PAGE, "chat");
}

/**
 * 一级页第一次打开：先播开场（有的话），点完开场的按钮再接这一页的页面导览；
 * 知识库没有开场，直接弹导览。换页时按 key 重新挂载，各页各自判断。
 */
function PageOnboarding({ activeTab }: { activeTab: SidebarTab }) {
  const [introPlaying, setIntroPlaying] = useState(() => {
    const kind = introKindForTab(activeTab);
    return kind !== null && !hasSeenPageIntro(kind);
  });
  usePageTourAutoStart(pageTourIdForTab(activeTab), !introPlaying);
  return <PageIntro activeTab={activeTab} onDone={() => setIntroPlaying(false)} />;
}

export function PrimaryPageRegion({
  activeTab,
  setActiveTab,
  settingsTab,
  setSettingsTab,
}: PrimaryPageRegionProps) {
  useReportNotifyPage(activeTab);
  return (
    <div className="flex flex-1 overflow-hidden">
      <div className="flex-1 min-w-0 pr-2 pt-0">
        <main className="relative h-full flex flex-col overflow-hidden rounded-lg bg-surface text-fg">
          <RegionErrorBoundary
            region={ERROR_REGION.PRIMARY_PAGE}
            resetKeys={[activeTab, settingsTab]}
            onError={rememberChatAsActivePage}
            fallback={({ error, reset }) => (
              <RegionErrorPanel
                error={error}
                onRetry={reset}
                onBackToChat={() => setActiveTab("chat")}
              />
            )}
          >
            {activeTab === "kb" && <KBPanel />}
            {activeTab === "skills" && <AbilityCenter />}
            {activeTab === "task" && <TaskPanel />}
            {activeTab === "issues" && <IssuesPage />}
            {activeTab === "team" && <AgentTeamPage />}
            {activeTab === "remote-control" && <RemoteControlPage />}
            <PluginPageOutlet activeTab={activeTab} setActiveTab={setActiveTab} />
            {activeTab === "settings" && (
              <SettingsPage
                initialTab={settingsTab}
                onTabChange={setSettingsTab}
                onShowChat={() => setActiveTab("chat")}
              />
            )}
            {activeTab === "help" && <HelpPage />}
            {/* 远端控制 / 能力 / 自动化节点 / 待办任务首次进入的开场（叠在当前页上方），
                以及知识库 / 能力 / 自动化节点 / 远端控制的页面导览。 */}
            <PageOnboarding key={activeTab} activeTab={activeTab} />
          </RegionErrorBoundary>
        </main>
      </div>
    </div>
  );
}
