import { useBrowserCredentialStore } from "./browserCredentialStore";
import { useBrowserHistoryStore } from "./browserHistoryStore";
import { useBrowserIdentityStore } from "./browserIdentityStore";
import { useArtifactOutputStore } from "./artifactOutputStore";
import {
  resetTaskBuilderRuntimeState,
  useTaskBuilderStore,
} from "../features/task/builder/taskBuilderStore";
import { useTaskGraphStore } from "../features/task/taskGraphStore";
import { resetTaskRuntimeState, useTaskStore } from "../features/task/taskStore";
import { useChatStore } from "./chatStore";
import { useConfigStore } from "./configStore";
import { useDocxViewStore } from "./docxViewStore";
import { useEditorStore } from "./editorStore";
import { resetGitWorkspaceTracking, useGitStore } from "./gitStore";
import { clearWorkspaceCaches } from "../features/workspace-cache";
import { rehydrateThemeFirstFrameCache } from "../features/theme/runtime/themeFirstFrameCache";
import { useModelStore } from "./modelStore";
import { useSshConnectionStore } from "./sshConnectionStore";
import { useSshProfileStore } from "./sshProfileStore";
import { useTapDataStore } from "./tapDataStore";
import { useTerminalStore } from "./terminalStore";
import { useUiPreferences } from "./uiPreferencesStore";
import { useWorkspaceStore } from "./workspaceStore";
import { usePluginWorkspaceStore } from "../features/plugin-workspace";
import { usePluginActivationStore } from "../features/plugin-workspace/pluginActivationStore";
import { useOwnedThreadsStore } from "../features/plugin-agent-lite/ownedThreadsStore";
import { resetPluginAgentLiteRuntime } from "../features/plugin-agent-lite/runQueue";
import { useEnterpriseEntitlementStore } from "./enterpriseEntitlementStore";
import { useQueuedMessageStore } from "./queuedMessageStore";
import { resetEditChangesRefresh, useEditChangesStore } from "./editChangesStore";
import { reconcileBrowserWebviews, resetBrowserWebviewSession } from "./browserTabManager";
import { resetBrowserOverlaySuspend } from "./browserOverlaySuspend";
import { cancelAndDrainChatPersistence } from "./chatPersistence";
import { resetThreadHydration } from "./chatHydrationGate";
import { resetThreadLoadFlights } from "./chatActions/threadLoadAction";
import { resetThreadHydrationFlights } from "./chatActions/threadHydrateAction";
import { resetStreamBindings } from "./chatActions/streamRecovery";
import { flushChatNotify } from "./chatNotifyHold";
import { scopedPersistStorage } from "../platform/scopedStorage";
import { logger } from "../platform/log";
import { useFocusStore } from "../features/focus/focusStore";
import { hydrateFocusStore, resetFocusPersistence } from "../features/focus/focusPersistence";
import { useTeamLibraryStore } from "../features/agent-team/teamLibraryStore";
import { hydrateTeamLibrary } from "../features/agent-team/teamLibraryPersistence";
import { useOfficeStore } from "../features/agent-team/officeStore";
import { useCustomFontStore } from "./customFontStore";
import { stopAllCiPolling, useForgeStore } from "../features/git-actions/forgeStore";
import { useGitActionsStore } from "../features/git-actions/gitActionsStore";
import { useGitMergeStore } from "../features/git-actions/gitMergeStore";
import { useGitPublishStore } from "../features/git-actions/gitPublishStore";
import { useCicdStore } from "../features/cicd/cicdStore";
import { useTabFoldStore } from "../features/chat/tab-fold/tabFoldStore";
import { useSidebarFolderStore } from "../features/chat/sidebarFolders/sidebarFolderStore";
import { useSidebarMasterExpandStore } from "../features/chat/master-slave/sidebar/sidebarMasterExpandStore";
import { useForkReleaseStore } from "../features/chat/sidebarForks/forkReleaseStore";
import { useCompositeMembersShownStore } from "../features/chat/sidebarComposite/compositeMembersShownStore";
import { useColleagueStripStore } from "../features/chat/colleague-strip/stripStore";
import { useAnnotationSendStore } from "../features/editor/markdown-annotations/annotationSendStore";
import { useFilePreviewModeStore } from "./filePreviewModeStore";
import { useThreadAccessScopeStore } from "./threadAccessScopeStore";
import { useConversationFindStore } from "../features/conversation-find/conversationFindStore";
import { useThreadSafetyStore } from "./threadSafetyStore";
import { useIssuesStore } from "../features/issues/issuesStore";
import { usePendingOffersStore } from "../features/issues/colleague/pendingOffersStore";
import { useDispatchAllowlistStore } from "../features/issues/allowlist/allowlistStore";
import { useIntakeStore } from "../features/issues/intake/intakeStore";
import { useWritebackStore } from "../features/issues/writeback/writebackStore";
import { resetIssueDeliverer } from "../features/issues/issueDeliverer";
import { useIssueSyncStore } from "../features/issues/sync/issueSyncStore";
import { useIssueListCollapsedStore } from "../features/issues/list/collapsedGroupsStore";
import { useIssuesLayoutStore } from "../features/issues/board/layoutStore";
import { usePendingQuestionsStore } from "../features/issues/questions/pendingQuestionsStore";
import { resetTurnSummaryNotifications } from "../features/desktop-notification/turnSummaryNotifications";
import { resetAbortedTurns } from "../features/desktop-notification/abortedTurns";
import { useScheduleInboxStore } from "../features/thread-schedule/inbox/inboxStore";
import { useThreadScheduleStore } from "../features/thread-schedule/threadScheduleStore";
import { useWorkflowScheduleSeenStore } from "../features/task/schedule/workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "../features/task/schedule/workflowScheduleStore";
import { resetScheduleNotifications } from "../features/thread-schedule/inbox/scheduleNotifications";
import { resetScheduledRunTimeouts } from "../features/mobile-companion/scheduledRunTimeout";
import { useProjectInstructionNoticeStore } from "../features/chat/projectInstructionNotice";
import { TEAM_SKILLS } from "../flavor/teamSkills";
import { useThreadDelistedNoticeStore } from "../features/model-delisting/threadDelistedNotice";
import { useModelNameMemoryStore } from "./modelNameMemoryStore";
import { useOsStripStore } from "../features/os-notify/osStripStore";
import { useNotifyPolicyStore } from "../features/os-notify/notifyPolicyStore";
import { resetOsNotifySources } from "../features/os-notify/osNotifyReset";
import { useMeUsageCardOpenStore } from "../features/me-core/usage/meUsageCardOpenStore";

interface ResettableStore {
  getInitialState: () => unknown;
  setState: (state: unknown, replace?: boolean) => void;
}

const USER_STORES = [
  useChatStore,
  useWorkspaceStore,
  useModelStore,
  useConfigStore,
  useEditorStore,
  useTerminalStore,
  useGitStore,
  useSshConnectionStore,
  useSshProfileStore,
  useTapDataStore,
  useBrowserHistoryStore,
  useBrowserCredentialStore,
  useBrowserIdentityStore,
  useArtifactOutputStore,
  useDocxViewStore,
  useUiPreferences,
  useTaskStore,
  useTaskGraphStore,
  useTaskBuilderStore,
  usePluginWorkspaceStore,
  usePluginActivationStore,
  useOwnedThreadsStore,
  useEnterpriseEntitlementStore,
  useQueuedMessageStore,
  useEditChangesStore,
  useFocusStore,
  useTeamLibraryStore,
  useOfficeStore,
  useCustomFontStore,
  useForgeStore,
  useGitActionsStore,
  useGitMergeStore,
  useGitPublishStore,
  useCicdStore,
  useTabFoldStore,
  useAnnotationSendStore,
  useFilePreviewModeStore,
  useSidebarMasterExpandStore,
  useForkReleaseStore,
  useCompositeMembersShownStore,
  useIssuesStore,
  useIssueSyncStore,
  useIntakeStore,
  useColleagueStripStore,
  useWritebackStore,
  useIssueListCollapsedStore,
  useIssuesLayoutStore,
  usePendingQuestionsStore,
  usePendingOffersStore,
  useDispatchAllowlistStore,
  useWorkflowScheduleSeenStore,
  useThreadDelistedNoticeStore,
  useModelNameMemoryStore,
  useOsStripStore,
  useNotifyPolicyStore,
  useMeUsageCardOpenStore,
] as unknown as ResettableStore[];

/** 登出边界清除所有用户态内存，防止登录页或下一账号看到上一账号快照。 */
/**
 * 收尾动作（停流、关终端 / 插件 / 专注 / 浏览器子视图、重读新作用域）只尽力而为：
 * 任一失败只记日志、继续往下。若让它们抛出，登出会停在「退出清理未完成」且重试
 * 必然同样失败——用户被永久锁在阻断层里。真正必须成功的只有下面清空内存状态那段。
 */
async function bestEffort(step: string, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (error) {
    logger.warn(`[auth] reset user stores: ${step} failed`, error);
  }
}

export async function resetUserStores(): Promise<void> {
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
  // 后台流积压的对话 store 通知先发出去，订阅方拿到完整的旧账号状态再清空（Q-286 1c）。
  await bestEffort("flush chat notifications", flushChatNotify);
  await bestEffort("drain chat persistence", cancelAndDrainChatPersistence);
  await bestEffort("reset runtime state", () => {
    resetThreadHydration();
    resetThreadLoadFlights();
    resetThreadHydrationFlights();
    resetStreamBindings();
    resetTaskBuilderRuntimeState();
    resetTaskRuntimeState();
    resetTurnSummaryNotifications();
    resetAbortedTurns();
    resetScheduleNotifications();
    resetOsNotifySources();
    stopAllCiPolling();
    resetIssueDeliverer();
    resetPluginAgentLiteRuntime();
  });
  await bestEffort("stop streaming", () => {
    const chat = useChatStore.getState();
    for (const threadId of Object.keys(chat.streamingByThread)) {
      chat.stopStreaming(threadId, "app_exit");
    }
  });
  await bestEffort("kill terminals", () => {
    const terminal = useTerminalStore.getState();
    return Promise.allSettled(terminal.sessions.map((session) => terminal.kill(session.shell_id)));
  });
  await bestEffort("close plugin workspaces", () => usePluginWorkspaceStore.getState().closeAll());
  await bestEffort("stop focus", () => useFocusStore.getState().stopAll());
  await bestEffort("reset focus persistence", resetFocusPersistence);
  // 编辑器 store 重置后 BrowserTabBody 的 hide 找不到 tab（no-op），原生 HWND
  // 会留在登录页上。必须先对账关掉全部 browser-tab-* 子视图。
  await bestEffort("close browser views", () => reconcileBrowserWebviews([]));
  await bestEffort("reset browser session", () => {
    resetBrowserWebviewSession();
    resetBrowserOverlaySuspend();
  });

  // 只清内存：persist 会把 setState 写回磁盘，先挡住写入，等下面 rehydrate 重新读过再放开。
  scopedPersistStorage.forgetHydration();
  for (const store of USER_STORES) {
    store.setState(store.getInitialState(), true);
  }
  // 安全档镜像不持久化：清空后由新账号的 MobileCompanionHost 重新拉 snapshot。
  useThreadSafetyStore.getState().reset();
  // 侧栏分组镜像同理（0.4.7 起存 user.db）：清空后由新账号下次 ensureLoaded 重拉。
  useSidebarFolderStore.getState().reset();
  // 对话访问范围镜像同理：上一账号的覆盖、草稿选择一并清掉，由新账号重新拉 snapshot。
  useThreadAccessScopeStore.getState().reset();
  // 对话定时的定时项、运行记录与未读角标属于上一账号：清空后由新账号重新读。
  useScheduleInboxStore.getState().reset();
  useThreadScheduleStore.getState().reset();
  // 上面清空运行中的定时轮时，还没停完的流会被记成「超时」：那是上一账号的，一并清掉。
  resetScheduledRunTimeouts();
  // 定时工作流的任务与运行索引（消息中心工作流条目用）同理。
  useWorkflowScheduleStore.getState().reset();
  // 按工作区的文件树 / git 缓存只在内存里，跟着一起清掉。
  clearWorkspaceCaches();
  resetGitWorkspaceTracking();
  // 改动栏在途的列表请求属于上一账号：作废它们，返回时不再写回。
  resetEditChangesRefresh();
  // 输入框上方的非阻塞提示带上一账号的内容（企业 Skill 名称、工作区规则路径）。
  TEAM_SKILLS.resetSkippedSkills();
  useProjectInstructionNoticeStore.setState({ byThread: {} });
  await bestEffort("rehydrate persisted stores", rehydrateUserPersistedStores);
}

export async function rehydrateUserPersistedStores(): Promise<void> {
  await Promise.all([
    useModelStore.persist.rehydrate(),
    useTaskBuilderStore.persist.rehydrate(),
    usePluginActivationStore.persist.rehydrate(),
    useOwnedThreadsStore.persist.rehydrate(),
    useCustomFontStore.persist.rehydrate(),
    useTabFoldStore.persist.rehydrate(),
    useAnnotationSendStore.persist.rehydrate(),
    useFilePreviewModeStore.persist.rehydrate(),
    useQueuedMessageStore.persist.rehydrate(),
    useSidebarMasterExpandStore.persist.rehydrate(),
    useForkReleaseStore.persist.rehydrate(),
    useCompositeMembersShownStore.persist.rehydrate(),
    useIssueListCollapsedStore.persist.rehydrate(),
    useIssuesLayoutStore.persist.rehydrate(),
    useWorkflowScheduleSeenStore.persist.rehydrate(),
    useThreadDelistedNoticeStore.persist.rehydrate(),
    useModelNameMemoryStore.persist.rehydrate(),
    useMeUsageCardOpenStore.persist.rehydrate(),
    hydrateFocusStore(),
    hydrateTeamLibrary(),
    // 主题首帧缓存按账号存：重读新账号那份（同步）。
    Promise.resolve().then(rehydrateThemeFirstFrameCache),
  ]);
}
