import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { AppDivider } from "../../../shared/ui/AppDivider";
import { UndoToastHost } from "../../../shared/ui/UndoToast";
import { SIDEBAR_GUTTER_CLASS } from "../../../shared/ui/sidebarGutter";
import { useChatStore } from "../../../stores/chatStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { useSshConnectionStore } from "../../../stores/sshConnectionStore";
import { useHoldSidebarFloating } from "../../../stores/sidebarFloatingStore";
import { useRemoteTurnStore } from "../../../features/remote-control/remoteTurnStore";
import { useProjectCreation } from "../../../features/workspace-create/useProjectCreation";
import { ProjectCreationDialogs } from "../../../features/workspace-create/ProjectCreationDialogs";
import { useCicdThreadIds } from "../../../features/cicd/conversations/cicdConversationStore";
import { CicdConversationDrawer } from "../../../features/cicd/conversations/CicdConversationDrawer";
import { useWorkspaceSortList } from "../../../features/workspace-order/useWorkspaceSortList";
import { ProjectDrawerList } from "../../../features/chat/master-slave/sidebar/ProjectDrawerList";
import { SidebarLinkContext } from "../../../features/chat/master-slave/sidebar/sidebarLinkContext";
import { useSidebarLinkView } from "../../../features/chat/master-slave/sidebar/useSidebarLinkView";
import { useSidebarArchiveView } from "../../../features/workspace-archive/archiveVisibility";
import { ArchivedProjectsEntry } from "../../../features/workspace-archive/ArchivedProjectsEntry";
import { useSidebarBlankMenu } from "../../../features/chat/sidebarRead/useSidebarBlankMenu";
import { SidebarDeleteConfirm } from "./SidebarDeleteConfirm";
import { notifyProjectDeleted, useSidebarDeleteFlow } from "./useSidebarDeleteFlow";
import { DeleteProjectDialog } from "../../../features/workspace-delete";
import { SidebarActiveDrawerContext } from "./sidebarCurrentBlock";
import { SidebarNewProjectButton } from "./SidebarNewProjectButton";
import { ForkReleaseToast } from "../../../features/chat/sidebarForks/ForkReleaseToast";
import { SidebarSelectionHost } from "../../../features/chat/sidebarSelection/SidebarSelectionHost";
import { EditCompositeMembersModal } from "./EditCompositeMembersModal";
import { EditSshConnectionModal } from "./EditSshConnectionModal";
import { ConvertToCompositeModal } from "./ConvertToCompositeModal";
import { WorkspaceDrawer } from "./WorkspaceDrawer";
import { useCompositeProjectEditors } from "./useCompositeProjectEditors";
import { useRevealActiveDrawer } from "./useRevealActiveDrawer";
import {
  drawerKeyForThread,
  partitionSidebarThreads,
  SIDEBAR_DRAWER_KEY_CICD,
  SIDEBAR_DRAWER_KEY_GLOBAL,
  SIDEBAR_DRAWER_KEY_PENDING_RECOVERY,
  SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT,
  WORKSPACE_KIND_COMPOSITE,
} from "./constants";

export function ChatSidebar() {
  const { t } = useTranslation("workspace");
  const threads = useChatStore((s) => s.threads);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const createThread = useChatStore((s) => s.createThread);
  const switchThread = useChatStore((s) => s.switchThread);
  const renameThread = useChatStore((s) => s.renameThread);
  const toggleThreadPin = useChatStore((s) => s.toggleThreadPin);
  const streamingByThread = useChatStore((s) => s.streamingByThread);
  const busyRemoteThreads = useRemoteTurnStore((s) => s.busyThreads);
  // 按字段浅比较订阅，而不是整店订阅：agent 写文件时 fileTreeNonce / fileTreeInvalidation
  // 频繁自增，整店订阅会让整列抽屉跟着每次都重渲。
  const {
    state: wsState,
    integrityReport,
    load,
    loadIntegrityReport,
    registerProject,
    registerRemoteProject,
    compositeMembers,
    loadCompositeMembers,
    renameProject,
    setProjectPinned,
  } = useWorkspaceStore(
    useShallow((s) => ({
      state: s.state,
      integrityReport: s.integrityReport,
      load: s.load,
      loadIntegrityReport: s.loadIntegrityReport,
      registerProject: s.registerProject,
      registerRemoteProject: s.registerRemoteProject,
      compositeMembers: s.compositeMembers,
      loadCompositeMembers: s.loadCompositeMembers,
      renameProject: s.renameProject,
      setProjectPinned: s.setProjectPinned,
    })),
  );
  const sshStatusByProfile = useSshConnectionStore((s) => s.statusByProfile);
  const initSshConnectionListener = useSshConnectionStore((s) => s.init);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const projectCreation = useProjectCreation();
  const deleteFlow = useSidebarDeleteFlow();
  const { pendingDelete, setPendingDelete, requestDeleteThread, deletingProject } = deleteFlow;
  const [editingSshProfileId, setEditingSshProfileId] = useState<string | null>(null);
  const {
    editingComposite,
    memberSaving,
    memberError,
    openMemberEditor,
    closeMemberEditor,
    saveMembers,
    converting,
    convertSaving,
    convertError,
    openConverter,
    closeConverter,
    saveConversion,
  } = useCompositeProjectEditors();
  useHoldSidebarFloating(
    projectCreation.creating ||
      editingComposite !== null ||
      converting !== null ||
      editingSshProfileId !== null ||
      pendingDelete !== null ||
      deletingProject !== null ||
      projectCreation.pendingReconcile !== null,
  );

  // 侧栏收起 / 展开、悬浮抽屉每次悬停都会把本组件卸掉重挂。项目清单已在店里就不再重拉：
  // 每次 load 都会换出一个新的 state 对象，连带文件工作区、git 状态栏等所有订阅方重渲，
  // 而写入方（注册 / 重命名 / 删除 …）本就会在落库后自行 load，这里重复拉一次并无新鲜度收益。
  // 完整性报告只有这里消费，且写入方不都刷它，仍按挂载刷新兜底。
  const wsLoaded = wsState !== null;
  useEffect(() => {
    if (!wsLoaded) void load();
  }, [wsLoaded, load]);
  useEffect(() => {
    void loadIntegrityReport();
    initSshConnectionListener();
  }, [loadIntegrityReport, initSshConnectionListener]);

  const workspaceUuids = useMemo(
    () => new Set((wsState?.workspaces ?? []).map((workspace) => workspace.uuid)),
    [wsState],
  );
  const orphanThreadIds = useMemo(
    () => new Set((integrityReport?.orphanThreads ?? []).map((thread) => thread.id)),
    [integrityReport],
  );
  const cicdThreadIds = useCicdThreadIds();
  const sortList = useWorkspaceSortList(wsState?.workspaces);
  const activeDrawerKey = useMemo(() => {
    const active = threads.find((thread) => thread.id === activeThreadId);
    return drawerKeyForThread(active, workspaceUuids, orphanThreadIds, cicdThreadIds);
  }, [threads, activeThreadId, workspaceUuids, orphanThreadIds, cicdThreadIds]);

  useRevealActiveDrawer({
    activeThreadId,
    activeDrawerKey,
    threads,
    setExpanded,
  });

  // 展开的联调组懒加载成员清单；改成员由 store 在写入后直接刷新缓存，这里不必轮询。
  useEffect(() => {
    for (const ws of wsState?.workspaces ?? []) {
      if (
        ws.kind === WORKSPACE_KIND_COMPOSITE &&
        expanded[ws.uuid] === true &&
        !compositeMembers[ws.uuid]
      ) {
        void loadCompositeMembers(ws.uuid);
      }
    }
  }, [wsState, expanded, compositeMembers, loadCompositeMembers]);

  // 已归档的项目与对话先收起（当前对话所在的暂留）；从对话与跨项目组成员再剔掉，然后按抽屉分桶。
  const archiveView = useSidebarArchiveView(wsState?.workspaces, threads, activeThreadId);
  const blankMenu = useSidebarBlankMenu(archiveView.threads);
  const linkView = useSidebarLinkView(archiveView.threads, archiveView.workspaces);
  const visibleThreads = linkView.view.visibleThreads;
  const threadBuckets = useMemo(
    () => partitionSidebarThreads(visibleThreads, workspaceUuids, orphanThreadIds, cicdThreadIds),
    [visibleThreads, workspaceUuids, orphanThreadIds, cicdThreadIds],
  );
  const globalThreads = threadBuckets.global;
  const hasRunningThread = (drawerThreads: typeof threads) =>
    drawerThreads.some((thread) => streamingByThread[thread.id] || busyRemoteThreads[thread.id]);

  const toggleDrawer = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // 对话行是 memo 的：这些回调必须引用稳定，否则每次展开 / 收起都会重渲所有已展开项目的全部对话行。
  const handleRenameThread = useCallback(
    (id: string, title: string) => void renameThread(id, title),
    [renameThread],
  );
  const handleToggleThreadPin = useCallback(
    (id: string, pinned: boolean) => void toggleThreadPin(id, pinned),
    [toggleThreadPin],
  );
  /** 每个抽屉共用的对话行交互。 */
  const rowProps = {
    activeThreadId,
    onSwitch: switchThread,
    onDelete: requestDeleteThread,
    onRename: handleRenameThread,
    onTogglePin: handleToggleThreadPin,
  };

  // 顺序（用户 04:41 / 04:44）：一级导航 → 分割线 → CI/CD → 全局 → 同样的分割线 → 新建项目 →
  // 待恢复 / 项目状态不可用 → 各项目。第一条分割线以下都在同一个滚动区里，导航固定。
  return (
    <div className="flex-1 flex flex-col min-h-0">
      <AppDivider />

      <SidebarActiveDrawerContext.Provider value={activeDrawerKey}>
        <SidebarLinkContext.Provider value={linkView.context}>
          <div
            ref={sortList.listRef}
            {...sortList.listProps}
            onContextMenu={blankMenu.onContextMenu}
            data-testid="chat-sidebar-scroll"
            className={`sd-sidebar-thread-scroll flex-1 overflow-y-auto ${SIDEBAR_GUTTER_CLASS} pt-2 pb-2 space-y-1`}
          >
            <CicdConversationDrawer
              threads={threadBuckets.cicd}
              workspaces={wsState?.workspaces ?? []}
              expanded={expanded[SIDEBAR_DRAWER_KEY_CICD] === true}
              onToggle={() => toggleDrawer(SIDEBAR_DRAWER_KEY_CICD)}
              {...rowProps}
              isRunning={hasRunningThread(threadBuckets.cicd)}
            />

            <WorkspaceDrawer
              title={t("sidebar.globalDrawer")}
              drawerKey={SIDEBAR_DRAWER_KEY_GLOBAL}
              expanded={expanded[SIDEBAR_DRAWER_KEY_GLOBAL] === true}
              onToggle={() => toggleDrawer(SIDEBAR_DRAWER_KEY_GLOBAL)}
              threads={globalThreads}
              onCreateThread={() => createThread(null)}
              {...rowProps}
              isRunning={hasRunningThread(globalThreads)}
            />

            <div
              className="-mx-[var(--sidebar-gutter,0.5rem)] py-1"
              data-testid="chat-sidebar-divider"
            >
              <AppDivider />
            </div>
            <SidebarNewProjectButton onClick={projectCreation.openCreate} />

            {threadBuckets.pendingRecovery.length > 0 && (
              <WorkspaceDrawer
                title={t("sidebar.pendingRecovery")}
                drawerKey={SIDEBAR_DRAWER_KEY_PENDING_RECOVERY}
                expanded={expanded[SIDEBAR_DRAWER_KEY_PENDING_RECOVERY] === true}
                onToggle={() => toggleDrawer(SIDEBAR_DRAWER_KEY_PENDING_RECOVERY)}
                threads={threadBuckets.pendingRecovery}
                {...rowProps}
                isRunning={hasRunningThread(threadBuckets.pendingRecovery)}
              />
            )}

            {threadBuckets.unresolvedProject.length > 0 && (
              <WorkspaceDrawer
                title={t("sidebar.projectStateUnavailable")}
                drawerKey={SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT}
                expanded={expanded[SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT] === true}
                onToggle={() => toggleDrawer(SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT)}
                threads={threadBuckets.unresolvedProject}
                {...rowProps}
                isRunning={hasRunningThread(threadBuckets.unresolvedProject)}
              />
            )}

            <ProjectDrawerList
              workspaces={archiveView.workspaces}
              keptArchivedUuid={archiveView.keptWorkspaceUuid}
              keptNote={t("sidebar.archivedKeptNote")}
              threadsByWorkspace={threadBuckets.byWorkspace}
              crossGroups={linkView.view.crossGroups}
              expanded={expanded}
              onToggleDrawer={toggleDrawer}
              sortList={sortList}
              rowProps={rowProps}
              isRunning={hasRunningThread}
              onCreateThread={(uuid) => createThread(uuid)}
              onSetPinned={(uuid, pinned) => void setProjectPinned(uuid, pinned)}
              onRename={(uuid, name) => void renameProject(uuid, name)}
              onRequestDelete={deleteFlow.setDeletingProject}
              onConvertToComposite={(uuid) => void openConverter(uuid)}
              sshStatusByProfile={sshStatusByProfile}
              onEditSshConnection={setEditingSshProfileId}
              compositeMembers={compositeMembers}
              onEditMembers={(uuid, name) => void openMemberEditor(uuid, name)}
            />
            <ArchivedProjectsEntry count={archiveView.archivedProjectCount} />
          </div>
        </SidebarLinkContext.Provider>
      </SidebarActiveDrawerContext.Provider>
      {blankMenu.menu}

      <ProjectCreationDialogs controller={projectCreation} workspaces={wsState?.workspaces ?? []} />
      {/* 成员清单还在路上时先不渲染：弹窗用初始成员建草稿，空清单进去会让所有人显示未勾选。 */}
      {editingComposite && compositeMembers[editingComposite.uuid] && (
        <EditCompositeMembersModal
          key={editingComposite.uuid}
          groupName={editingComposite.name}
          workspaces={wsState?.workspaces ?? []}
          members={compositeMembers[editingComposite.uuid]}
          saving={memberSaving}
          error={memberError}
          onRegisterLocal={registerProject}
          onRegisterRemote={registerRemoteProject}
          onConfirm={(members) => void saveMembers(members)}
          onCancel={closeMemberEditor}
        />
      )}
      {converting && (
        <ConvertToCompositeModal
          key={converting.uuid}
          detection={converting.detection}
          saving={convertSaving}
          error={convertError}
          onConfirm={(members) => void saveConversion(members)}
          onCancel={closeConverter}
        />
      )}
      {editingSshProfileId && (
        <EditSshConnectionModal
          profileId={editingSshProfileId}
          onClose={() => setEditingSshProfileId(null)}
        />
      )}
      {pendingDelete && (
        <SidebarDeleteConfirm
          pending={pendingDelete}
          onConfirm={() => void deleteFlow.confirmDelete()}
          onCancel={() => setPendingDelete(null)}
        />
      )}
      {deletingProject && (
        <DeleteProjectDialog
          workspace={deletingProject}
          onClose={() => deleteFlow.setDeletingProject(null)}
          onDeleted={(count) => notifyProjectDeleted(deletingProject.name, count)}
        />
      )}
      <SidebarSelectionHost />
      <ForkReleaseToast />
      <UndoToastHost />
    </div>
  );
}
