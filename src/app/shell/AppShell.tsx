import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { selectShellAuthenticated, useAuthStore } from "../../stores/authStore";
import { useConfigStore } from "../../stores/configStore";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { GuardedAuthEntryPage, GuardedOnboardingWizard, ShellSideHosts } from "./ShellGuardedViews";
import { AppLayout } from "../../components/Layout/AppLayout";
import { DelistedModelsNotice } from "../../features/model-delisting/DelistedModelsNotice";
import { refreshSystemBrowser } from "../../features/app-open/systemBrowser";
import { StartupFailurePage } from "../../features/diagnostics";
import { useAnnouncementStore } from "../../features/announcements";
import { useStartupFailureGate } from "./useStartupFailureGate";
import { useServerReadiness } from "./useServerReadiness";
import { useAuthLogoutListener } from "./useAuthLogoutListener";
import { useUiPrefExternalSync } from "./useUiPrefExternalSync";
import { useAccountScopeFollow } from "../../features/multi-window/useAccountScopeFollow";
import { useWindowThreadOwners } from "../../features/multi-window/useWindowThreadOwners";
import { useSidecarLifecycle } from "./useSidecarLifecycle";
import { useAgentStreamE2eObserver } from "./useAgentStreamE2eObserver";
import { useTaskHostEvents } from "../../features/task/useTaskHostEvents";
import { useFocusHostEvents } from "../../features/focus/useFocusHostEvents";
import { useBackgroundSubagents } from "../../features/background-subagents/useBackgroundSubagents";
import { usePeerInbox } from "../../features/peer-inbox/usePeerInbox";
import { usePluginFileOpen } from "../../features/plugin-file-open/usePluginFileOpen";
import { usePluginWindowAuthGate } from "../../features/plugin-window/usePluginWindowAuthGate";
import { PluginFileInstallHost } from "../../features/plugin-file-open/PluginFileInstallHost";
import { useUpdateCheckScheduler } from "../../features/updates/useUpdateCheckScheduler";
import { TEAM_AUTH_PAGES } from "../../flavor/teamAuthPages";
import { I18nAppShell } from "../../i18n/I18nAppShell";
import { useMacOSMenubarTray } from "../../components/chrome/useMacOSMenubarTray";
import { useLidAwakeTraySync } from "../../features/mac-lid";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { GlobalFolderSetup } from "../../features/global-folder/GlobalFolderSetup";
import { resolveGlobalFolderGate } from "../../features/global-folder/globalFolderGate";
import { ensureTrayIcon } from "../../components/chrome/closeBehavior";
import { isMacOS } from "../../platform/os";
import { isMainWindow } from "../../platform/windowIdentity";
import { useMainCloseFallback } from "../../components/chrome/mainCloseFallback";
import { TEAM_SKILL_UI } from "../../flavor/teamSkillUi";
import { IslandSetupDialog, IslandShell, useIslandStore } from "../../features/island";
import { NotificationPermissionModal } from "../../features/notification-permission";
import { SystemPrivacyPrompt } from "../../features/system-privacy";
import { MacPermissionsModal } from "../../features/mac-permissions";
import { initializeAccountScopeToken } from "../../platform/accountScope";
import { logger } from "../../platform/log";
import { rehydrateUserPersistedStores } from "../../stores/resetUserStores";
import { SPLASH_DEMAND, useSplashDemand } from "../../features/startup-splash/splashDemand";
import { SHELL_SCOPE_KEY_PREFIX, scopeKey } from "./shellScopeKeys";
import { ThemeHost } from "../../features/theme/ThemeHost";
import { ServerErrorView, SidecarFailedView, SidecarRestartingNotice } from "./ShellErrorViews";
import { ShellScopeRoot } from "./ShellScopeRoot";
import { SHELL_VIEW, resolveShellView, type ShellView } from "./shellView";

/**
 * 应用主壳：承载启动期副作用编排（startup failure / server / sidecar
 * lifecycle / auth / config）和窗口分流后的渲染分支。
 *
 * P6-1：从 `src/App.tsx` 抽离；保持启动行为不变——
 *   - 副作用顺序与依赖与历史一致；
 *   - 渲染分支优先级（startup failure → server → login → sidecar →
 *     loading → onboarding → 窗口分流）与历史一致；
 *   - 不新增 sidecar 事件语义，不改变 `sidecar_ready` / `sidecar_failed`
 *     的现有订阅方式（完整产品化订阅留给 P10）。
 *
 * P7-7 PR-C：副作用编排下沉到 4 个子 hooks（`useStartupFailureGate` /
 * `useServerReadiness` / `useAuthLogoutListener` / `useSidecarLifecycle`），
 * 顶层只保留 hooks 装配 + 渲染分支判决。详见 `docs/P7全处理文档.md §5.7`。
 */
export function AppShell() {
  const isAuthenticated = useAuthStore(selectShellAuthenticated);
  const scopeRevision = useAuthStore((s) => s.scopeRevision);
  const config = useConfigStore((s) => s.config);
  const configError = useConfigStore((s) => s.error);
  const loadConfig = useConfigStore((s) => s.loadConfig);
  // 布局记忆：尽早加载 UI 偏好（栏宽/折叠态/左侧栏/一级页面），主布局等它有结果再渲染；
  // 读取失败（store 已重试）也算有结果：按默认值展示，store 不写盘，不卡在加载页。
  const prefsSettled = useUiPreferences((s) => s.loaded || s.loadFailed);
  const loadPrefs = useUiPreferences((s) => s.load);
  const initAnnouncements = useAnnouncementStore((s) => s.init);
  const workspaceState = useWorkspaceStore((s) => s.state);
  const workspaceLoading = useWorkspaceStore((s) => s.loading);
  const workspaceError = useWorkspaceStore((s) => s.error);
  const loadWorkspace = useWorkspaceStore((s) => s.load);

  const startupFailure = useStartupFailureGate();
  const { serverReady, serverError, retry: retryServer } = useServerReadiness(startupFailure);
  useAuthLogoutListener();
  // 多窗口：别的窗口换了账号，本窗口的前端状态与令牌都已过期，整页重载。
  useAccountScopeFollow();
  useWindowThreadOwners();
  const { sidecarLifecycle, sidecarRestarting, retrySidecar } = useSidecarLifecycle(startupFailure);
  // 宿主统一同步：登录 + sidecar ready 后激活，按版本号（响应头 / done 帧 / 低频对账）判断是否拉取。
  TEAM_SKILL_UI.useEnterpriseSkillSync(
    startupFailure === null &&
      serverReady &&
      isAuthenticated &&
      sidecarLifecycle.status === "ready",
    scopeRevision,
  );
  // P10-5b 评审收口：旁路观察 agent_stream 的 `done` 终结帧到 `<body data-e2e-last-stream-event>`，
  // 让 abort 链路有可观察证据；与 chatStore 主 listener 解耦，stopStreaming 同步解绑主 listener
  // 不影响本通道。`error` 帧故意**不**记录（finding 3：`error.message` 是真实用户/系统内容，
  // 落到全局 dataset 会破坏隐私边界）。详见 `useAgentStreamE2eObserver` 文档。
  useAgentStreamE2eObserver();

  // 任务中心宿主事件桥（TASK_DUE 调度触发 / TASK_RUN_CHANGED 刷新）——
  // 全局挂载，调度执行不依赖任务页是否打开（设计 §7）。
  useTaskHostEvents();
  useFocusHostEvents();
  useBackgroundSubagents();
  usePeerInbox();
  usePluginFileOpen();
  useUiPrefExternalSync(); // 纯终端改了默认 shell 等 UI 偏好时，设置页实时刷新（`ui_pref_changed`）。
  usePluginWindowAuthGate(startupFailure === null && serverReady && !serverError, isAuthenticated);
  // 登录 / 引导等没有 AppLayout 的页面也要接住宿主「询问」档的系统关闭。
  useMainCloseFallback();

  // “在哪里打开”要显示默认浏览器真实图标：启动后先取一次，菜单第一次打开就不必等。
  useEffect(() => {
    refreshSystemBrowser();
  }, []);

  // beforeunload 时终止所有在途流（多流并行：逐个 thread 精确取消）。
  useEffect(() => {
    const abortAllStreams = () => {
      const chat = useChatStore.getState();
      for (const threadId of Object.keys(chat.streamingByThread)) {
        chat.stopStreaming(threadId, "app_exit");
      }
    };
    window.addEventListener("beforeunload", abortAllStreams);
    return () => window.removeEventListener("beforeunload", abortAllStreams);
  }, []);

  useEffect(() => {
    if (startupFailure === null) {
      void initializeAccountScopeToken()
        .then(() => rehydrateUserPersistedStores())
        .catch((error) => {
          logger.error("[scope] failed to initialize account scope token", error);
        });
    }
  }, [scopeRevision, startupFailure]);

  useEffect(() => {
    if (startupFailure === null && isAuthenticated) {
      loadConfig();
    }
  }, [isAuthenticated, loadConfig, scopeRevision, startupFailure]);

  useEffect(() => {
    if (!prefsSettled) void loadPrefs();
  }, [prefsSettled, loadPrefs]);

  useEffect(() => {
    if (isAuthenticated && config) void loadWorkspace();
  }, [config, isAuthenticated, loadWorkspace, scopeRevision]);

  // sidecar 只在内存里记角色模型指派（远端渠道对话也靠它兜底）：每次（重）启动都把本地那份推回去。
  // 代际号每次（重）启动 +1，用它当依赖才能在重启后再推一次。
  const sidecarGeneration =
    sidecarLifecycle.status === "ready" ? sidecarLifecycle.generation : null;
  useEffect(() => {
    if (isAuthenticated && sidecarGeneration !== null)
      void useModelStore.getState().loadAssignments();
  }, [isAuthenticated, sidecarGeneration, scopeRevision]);

  // 公告未读判定依赖偏好(首装基线/已读指针),必须等 UI 偏好有结果再初始化。读取失败时照常
  // 拉列表(否则消息中心永远骨架),按全新安装静默红点;基线只进内存,不会写盘覆盖老用户指针。
  useEffect(() => {
    if (prefsSettled) void initAnnouncements();
  }, [prefsSettled, initAnnouncements]);

  // 服务器就绪即可检查更新（登录页也弹模态窗）。
  useUpdateCheckScheduler(serverReady);

  const view = resolveShellView({
    startupFailure,
    serverReady,
    serverError,
    isAuthenticated,
    sidecarStatus: sidecarLifecycle.status,
    hasConfig: config !== null,
    configError,
    setupCompleted: config?.setupCompleted ?? false,
    globalFolderGate: resolveGlobalFolderGate(workspaceState, workspaceLoading, workspaceError),
    prefsSettled,
  });
  // 加载画面由 App 外层的 `AppSplashLayer` 统一显示，这里只登记「主壳在等」。
  useSplashDemand(SPLASH_DEMAND.SHELL, view === SHELL_VIEW.WAITING);

  return (
    <I18nAppShell>
      {/* 同级作用域 key 必须带不同前缀：都用裸 scopeRevision 会撞 key，退出登录时旧主界面残留（F9）。 */}
      <AppShellContent
        key={scopeKey(SHELL_SCOPE_KEY_PREFIX, scopeRevision)}
        view={view}
        startupFailure={startupFailure}
        retryServer={retryServer}
        sidecarLifecycle={sidecarLifecycle}
        sidecarRestarting={sidecarRestarting}
        retrySidecar={retrySidecar}
        loadConfig={loadConfig}
        loadWorkspace={loadWorkspace}
      />
      {/* 更新弹窗、手机随行、皮肤桥：各自一道静默错误边界（A5）。 */}
      <ShellSideHosts isAuthenticated={isAuthenticated} scopeRevision={scopeRevision} />
      <TEAM_AUTH_PAGES.LogoutBlockingOverlay />
    </I18nAppShell>
  );
}

type AppShellContentProps = {
  view: ShellView;
  startupFailure: ReturnType<typeof useStartupFailureGate>;
  retryServer: () => void;
  sidecarLifecycle: ReturnType<typeof useSidecarLifecycle>["sidecarLifecycle"];
  sidecarRestarting: boolean;
  retrySidecar: () => void;
  loadConfig: () => void;
  loadWorkspace: () => Promise<void>;
};

function AppShellContent({
  view,
  startupFailure,
  retryServer,
  sidecarLifecycle,
  sidecarRestarting,
  retrySidecar,
  loadConfig,
  loadWorkspace,
}: AppShellContentProps) {
  const { t } = useTranslation("shell");
  // macOS：启动即在系统菜单栏常驻 SE 托盘图标（登录前后都在）。幂等，跨窗口
  // 重复调用由宿主 `tray_by_id` 去重；非 macOS / 非 Tauri 为 no-op。
  useMacOSMenubarTray({ show: t("tray.show"), exit: t("tray.exit") });
  // macOS 合盖继续工作（保护清单 §47）：托盘勾选项 + 暂停 / 恢复通知，只在主窗口生效。
  useLidAwakeTraySync();

  // 岛化：主窗口被宿主缩成小球 / 胶囊时换渲染根；形态镜像只在宿主命令成功后写入。
  const appForm = useIslandStore((s) => s.form);

  // Windows/Linux 托盘常驻：登录页 / 主界面 / 启动失败页均刷新菜单文案；宿主
  // setup 已创建图标，这里只 set_menu，不移除。
  // macOS 例外：菜单栏 SE 托盘由上方 `useMacOSMenubarTray` 负责，避免重复图标。
  useEffect(() => {
    if (isMacOS()) return;
    void ensureTrayIcon({
      show: t("tray.show"),
      hide: t("tray.hide"),
      exit: t("tray.exit"),
    }).catch(() => {});
  }, [t]);

  // 渲染分支由 `resolveShellView` 判决（详见 §5.7）；等待分支（WAITING）不渲染，由外层 `AppSplashLayer` 显示加载画面。
  let content: ReactNode = null;

  if (view === SHELL_VIEW.STARTUP_FAILURE && startupFailure) {
    content = <StartupFailurePage failure={startupFailure} />;
  } else if (view === SHELL_VIEW.SERVER_ERROR) {
    content = <ServerErrorView onRetry={retryServer} />;
  } else if (view === SHELL_VIEW.AUTH) {
    content = <GuardedAuthEntryPage />;
  } else if (view === SHELL_VIEW.SIDECAR_FAILED && sidecarLifecycle.status === "failed") {
    content = (
      <SidecarFailedView
        lifecycle={sidecarLifecycle}
        restarting={sidecarRestarting}
        onRetry={retrySidecar}
      />
    );
  } else if (view === SHELL_VIEW.CONFIG_ERROR) {
    // 读配置失败（store 不自动重试）：不再转圈，只留原来那句和重试按钮。
    content = (
      <div className="min-h-screen flex items-center justify-center bg-surface-neutral">
        <div className="flex flex-col items-center gap-3">
          <span className="text-body text-fg-muted">{t("loading.init")}</span>
          <button
            onClick={() => loadConfig()}
            className="mt-2 px-4 py-1.5 text-caption bg-brand-500 text-on-accent rounded-lg hover:bg-brand-600 transition-colors"
          >
            {t("retry")}
          </button>
        </div>
      </div>
    );
  } else if (view === SHELL_VIEW.GLOBAL_FOLDER_ERROR) {
    content = (
      <div className="min-h-screen flex flex-col gap-3 items-center justify-center bg-surface-neutral">
        <p className="text-body text-danger">{t("globalFolder.loadFailed")}</p>
        <button
          onClick={() => void loadWorkspace()}
          className="px-4 py-2 text-body bg-brand-500 text-on-accent hover:bg-brand-600"
        >
          {t("retry")}
        </button>
      </div>
    );
  } else if (view === SHELL_VIEW.GLOBAL_FOLDER_SETUP) {
    content = <GlobalFolderSetup />;
  } else if (view === SHELL_VIEW.ONBOARDING) {
    content = <GuardedOnboardingWizard />;
  } else if (view === SHELL_VIEW.READY && appForm === "island") {
    content = <IslandShell />;
  } else if (view === SHELL_VIEW.READY) {
    content = (
      <>
        <AppLayout />
        <PluginFileInstallHost />
        <ThemeHost />
        <IslandSetupDialog />
        {/* 岛形态不挂：那是置顶小窗，弹不下标准模态。授权是应用级的，多窗口下只在
            主窗口问一次，别每开一个工作区窗口就再弹一遍。 */}
        {/* macOS：全量授权向导里已含通知授权，不再单独弹通知引导（mac 分支，保护清单 §36）。 */}
        {isMainWindow() && (isMacOS() ? <MacPermissionsModal /> : <NotificationPermissionModal />)}
        <SystemPrivacyPrompt />
        <DelistedModelsNotice />
        <SidecarRestartingNotice lifecycle={sidecarLifecycle} />
      </>
    );
  }

  return <ShellScopeRoot>{content}</ShellScopeRoot>;
}
