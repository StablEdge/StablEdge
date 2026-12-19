import { useState, useEffect, useCallback } from "react";
import {
  DEFAULT_SETTINGS_TAB,
  resolveSettingsTab,
  type SettingsTab,
} from "../../features/settings";
import { HelpTitlebarMenu } from "../Help/HelpTitlebarMenu";
import { FileTitlebarMenu } from "../../features/file-menu";
import { PrimaryPageRegion } from "./PrimaryPageRegion";
import { usePluginAgentTriggerNavigation } from "./usePluginAgentTriggerNavigation";
import { useCrossPageRequestNavigation } from "./useCrossPageRequestNavigation";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { useEnterpriseEntitlementStore } from "../../stores/enterpriseEntitlementStore";
import { ChatSidebarFloatingLayer } from "./ChatSidebarFloatingLayer";
import { MainNavSidebarRegion } from "./MainNavSidebarRegion";
import { useSidebarDockAvailability } from "./useSidebarPresentation";
import { TitlebarRightActions } from "./TitlebarRightActions";
import { TitlebarSidebarToggle } from "./TitlebarSidebarToggle";
import { ChatWorkspaceShell, useChatPaneLayout } from "../../features/chat-workspace";
import { useLayoutEditMode } from "../../features/chat-workspace/layoutEditStore";
import { useEditorStore } from "../../stores/editorStore";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_SIDEBAR_OPEN,
  PREF_KEY_ACTIVE_PAGE,
  isSidebarTab,
  type SidebarTab,
} from "./layoutPrefs";
import { CustomTitlebar } from "../chrome/CustomTitlebar";
import { CloseConfirmDialog } from "../chrome/CloseConfirmDialog";
import { HideShortcutDialog } from "../chrome/HideShortcutDialog";
import { useHideShortcut } from "../chrome/useHideShortcut";
import { useMainWindowClose } from "../chrome/useMainWindowClose";
import { AppDivider } from "../../shared/ui/AppDivider";
import { AppTitlebarMark } from "../../shared/ui/AppTitlebarMark";
import { WindowErrorBoundary } from "../../app/shell/WindowShell";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { ERROR_REGION } from "../../app/shell/regionErrorConstants";
import { invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { listenUiEvent } from "../../platform/listen";
import { EVENT } from "../../platform/events";
import { useAppKeyboardShortcuts } from "./useAppKeyboardShortcuts";
import { useHostWorkspaceActions } from "./useHostWorkspaceActions";
import { UsageIntroDemoWorkspace } from "../../features/usage-intro";
import { useLayoutIntro } from "./useLayoutIntro";
import { MainWindowSideHosts } from "./MainWindowSideHosts";
import { ensureProfileRegisteredForExistingUser } from "../../stores/tapDataStore";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { PluginWorkspaceSwitcher } from "../../features/plugin-workspace";
import { MeModelTitlebarButton } from "../../features/me-core/MeModelTitlebarButton";
import { useRemoteControlHostEvents } from "../../features/remote-control/useRemoteControlHostEvents";
import { useThreadForkedSync } from "./useThreadForkedSync";
import { useThreadWorktreeSync } from "../../features/thread-worktree/useThreadWorktreeSync";
import { useSandboxBranchesChangedRefresh } from "../../features/subagent-branches/subagentBranchEvents";
import { useDesktopNotificationActivation } from "../../features/desktop-notification/useDesktopNotificationActivation";
import { useReportChatView } from "../../features/desktop-notification/displayedThreadsReport";
import { isMainWindow } from "../../platform/windowIdentity";
import { useWorkspacePluginWindowBridge } from "../../features/plugin-window";
import { TitlebarConversationSearch } from "./TitlebarConversationSearch";

export function AppLayout() {
  const setPref = useUiPreferences((s) => s.set);
  // 布局记忆：左侧栏展开态与一级页面从持久化偏好初始化（UI 偏好已在 AppShell
  // 启动门禁中 load 完成），变化时回写。
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => useUiPreferences.getState().values[PREF_KEY_SIDEBAR_OPEN] !== "0",
  );
  const [activeTab, setActiveTab] = useState<SidebarTab>(() => {
    const stored = useUiPreferences.getState().values[PREF_KEY_ACTIVE_PAGE];
    return isSidebarTab(stored) ? stored : "chat";
  });
  const [windowMaximized, setWindowMaximized] = useState(false);
  // 布局编辑模式仅是临时 UI 状态（不落库），离开对话页时复位避免重回时仍在编辑态。
  const layoutEditMode = useLayoutEditMode(activeTab === "chat");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(DEFAULT_SETTINGS_TAB);
  useEffect(() => {
    setPref(PREF_KEY_SIDEBAR_OPEN, sidebarOpen ? "1" : "0");
  }, [sidebarOpen, setPref]);
  useEffect(() => {
    setPref(PREF_KEY_ACTIVE_PAGE, activeTab);
  }, [activeTab, setPref]);

  const handlePluginAgentTriggered = useCallback(() => {
    setActiveTab("chat");
    setPref(PREF_KEY_ACTIVE_PAGE, "chat");
  }, [setPref]);
  usePluginAgentTriggerNavigation(handlePluginAgentTriggered);

  // 产物卡片上的「安装」→ 能力页；任务草稿卡片的「在任务中心打开」→ 任务页。
  useCrossPageRequestNavigation(setActiveTab);

  // 布局编辑 overlay 是 DOM 层；切走对话页时工作区也只是 CSS hidden。
  // 两种状态都必须挂起原生子 WebView。合并成一个 hook，避免切页同时退出编辑态时
  // 两个引用计数 effect 先恢复再挂起，异步 show/hide 乱序导致子视图漏出来。
  const hideShortcut = useHideShortcut();
  useOverlayBrowserAvoidance(activeTab !== "chat" || layoutEditMode || hideShortcut.cleanMode);

  // 启动时恢复上次打开的编辑器标签与激活标签，再恢复分屏布局（依赖标签已就位），
  // 并加载浏览历史（仅主窗口）。
  useEffect(() => {
    void useEditorStore
      .getState()
      .restoreSession()
      .then(() => useEditorStore.getState().restoreSplitLayout());
    void useBrowserHistoryStore.getState().load();
    void ensureProfileRegisteredForExistingUser();
  }, []);

  useAppKeyboardShortcuts();

  const loadConversations = useChatStore((s) => s.loadConversations);
  const refreshThreadList = useChatStore((s) => s.refreshThreadList);
  const loadModels = useModelStore((s) => s.loadModels);
  const loadAssignments = useModelStore((s) => s.loadAssignments);
  const refreshEntitlement = useEnterpriseEntitlementStore((s) => s.refresh);

  useEffect(() => {
    loadConversations();
    loadModels();
    loadAssignments();
    void refreshEntitlement();
  }, [loadConversations, loadModels, loadAssignments, refreshEntitlement]);

  useThreadForkedSync(refreshThreadList);
  useThreadWorktreeSync();
  useSandboxBranchesChangedRefresh();
  useWorkspacePluginWindowBridge();
  // 系统通知卡片点击：宿主已聚焦窗口，这里回到聊天页并切到发通知的那条对话。
  const showChatPage = useCallback(() => setActiveTab("chat"), []);
  useDesktopNotificationActivation(showChatPage);
  // 宿主据此判断用户是否正盯着发通知的对话；停在别的页面或极简态时上报空。
  useReportChatView(activeTab === "chat" && !hideShortcut.cleanMode);
  useRemoteControlHostEvents(refreshThreadList, showChatPage);

  // 宿主要求打开浏览器标签 / 插件工作区、或使用引导要露出工作区时，先切回聊天页并记住。
  const showChatAndRemember = useCallback(() => {
    setActiveTab("chat");
    setPref(PREF_KEY_ACTIVE_PAGE, "chat");
  }, [setPref]);
  useHostWorkspaceActions(showChatAndRemember);

  // 关闭主窗口（标题栏 × 与任务栏 / Alt+F4）：按偏好收托盘 / 退出，或弹确认。
  const mainWindow = isMainWindow();
  const mainClose = useMainWindowClose(mainWindow);

  const ensureChatTabForIntro = showChatAndRemember;

  const openSettingsTab = useCallback(
    (tab: SettingsTab) => {
      setSettingsTab(tab);
      setActiveTab("settings");
      setPref(PREF_KEY_ACTIVE_PAGE, "settings");
    },
    [setPref],
  );

  const openAbout = useCallback(() => openSettingsTab("about"), [openSettingsTab]);

  useEffect(() => {
    const unlisten = listenUiEvent(EVENT.UI.OPEN_SETTINGS, (event) => {
      const tab: unknown = event.payload?.tab; // 载荷可能缺失（前端空值审查 D1）
      openSettingsTab(resolveSettingsTab(typeof tab === "string" ? tab : undefined));
    });
    return () => {
      void unlisten.then((dispose) => dispose());
    };
  }, [openSettingsTab]);

  const { startUsageGuide, startPageTour, introActive } = useLayoutIntro(
    activeTab,
    ensureChatTabForIntro,
  );

  const paneLayout = useChatPaneLayout({
    isChatActive: activeTab === "chat",
    windowMaximized,
  });
  const expandedSidebarDockMinWidth =
    activeTab === "chat" ? paneLayout.expandedSidebarDockMinWidth : 0;
  const canDockExpandedSidebar = useSidebarDockAvailability(expandedSidebarDockMinWidth);

  // Win10 仅切换系统窗口外框，内部卡片保留原有圆角和阴影。
  const windowFrameClassName =
    "se-app-frame flex h-screen flex-col overflow-hidden bg-app transition-colors duration-200";

  return (
    <div className={windowFrameClassName}>
      {hideShortcut.cleanMode && (
        <div
          data-testid="clean-mode-surface"
          data-clean-mode-surface
          className="fixed inset-0 z-[10000]"
          onMouseDown={(event) => {
            if (event.button !== 0 || event.detail > 1) return;
            event.preventDefault();
            // 极简态没有标题栏，拖动面也要在原生操作期间暂停动画。
            const root = event.currentTarget.ownerDocument.documentElement;
            root.classList.add("sd-window-dragging");
            void invokeCommand<void>(CMD.WINDOW_START_DRAGGING)
              .catch(() => {})
              .finally(() => root.classList.remove("sd-window-dragging"));
          }}
          onDoubleClick={hideShortcut.exitCleanMode}
        />
      )}
      <CustomTitlebar
        variant="solid"
        seamless
        onMaximizedChange={setWindowMaximized}
        onCloseRequest={mainWindow ? mainClose.request : undefined}
        centerContent={<TitlebarConversationSearch />}
        rightContent={<TitlebarRightActions activeTab={activeTab} />}
      >
        <div className="flex items-center gap-2">
          <AppTitlebarMark label="SE" className="shrink-0" />
          {canDockExpandedSidebar && (
            <TitlebarSidebarToggle
              sidebarOpen={sidebarOpen}
              onToggle={() => setSidebarOpen(!sidebarOpen)}
            />
          )}
          <AppDivider orientation="vertical" wrapperClassName="flex h-7 items-center py-1" />
          <FileTitlebarMenu
            menuHighlighted={activeTab === "settings" && settingsTab !== "about"}
            onOpenSettings={() => {
              setSettingsTab(DEFAULT_SETTINGS_TAB);
              setActiveTab("settings");
            }}
            onShowChat={ensureChatTabForIntro}
          />
          <MeModelTitlebarButton />
          <PluginWorkspaceSwitcher onActivateChat={ensureChatTabForIntro} />
          <HelpTitlebarMenu
            menuHighlighted={
              activeTab === "help" || (activeTab === "settings" && settingsTab === "about")
            }
            onOpenHelpPage={() => setActiveTab("help")}
            onStartUsageGuide={startUsageGuide}
            onStartPageTour={startPageTour}
            onOpenAbout={openAbout}
          />
        </div>
      </CustomTitlebar>

      <div className="relative flex flex-1 overflow-hidden">
        <MainNavSidebarRegion
          sidebarOpen={sidebarOpen}
          // 侧栏让位只发生在对话页：其余一级页面是单栏内容，没有会被挤坏的三栏约束。
          expandedDockMinWidth={expandedSidebarDockMinWidth}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
        />

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* 会话抽屉的悬浮形态叠在整个内容列之上，与页面容器同级——它不进对话工作区
              内部，布局树因此不会多出一块内容。 */}
          {activeTab === "chat" && (
            <ChatSidebarFloatingLayer activeTab={activeTab} setActiveTab={setActiveTab} />
          )}
          {/* 对话区、主页面区各有一道边界（A1）；外层这道只接卸载期抛出、内层接不到的异常。 */}
          <WindowErrorBoundary>
            {/* 对话工作区 keep-alive：流式中的 XMarkdown / 编辑器标签等子树不随一级页切换被卸载，
                切走时仅以 hidden 隐藏——与三栏 hidden 偏好同语义（layoutPrefs）。 */}
            <div
              data-testid="chat-workspace-keepalive"
              className={activeTab === "chat" ? "flex flex-1 flex-col overflow-hidden" : "hidden"}
            >
              <RegionErrorBoundary region={ERROR_REGION.CHAT_WORKSPACE}>
                {introActive ? (
                  <UsageIntroDemoWorkspace />
                ) : (
                  <ChatWorkspaceShell layout={paneLayout} layoutEditMode={layoutEditMode} />
                )}
              </RegionErrorBoundary>
            </div>
            {activeTab !== "chat" && (
              <PrimaryPageRegion
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                settingsTab={settingsTab}
                setSettingsTab={setSettingsTab}
              />
            )}
          </WindowErrorBoundary>
        </div>
      </div>
      <MainWindowSideHosts onShowChat={showChatPage} />
      <RegionErrorBoundary region={ERROR_REGION.CLOSE_DIALOGS} fallback="silent">
        {mainClose.dialogOpen && (
          <CloseConfirmDialog onChoose={mainClose.choose} onCancel={mainClose.cancel} />
        )}
        {hideShortcut.dialogOpen && (
          <HideShortcutDialog onChoose={hideShortcut.choose} onCancel={hideShortcut.cancelDialog} />
        )}
      </RegionErrorBoundary>
    </div>
  );
}
