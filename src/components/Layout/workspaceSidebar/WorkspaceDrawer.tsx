import { useContext, useId, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Thread } from "../../../entities/chat/types";
import { Collapse } from "../../../shared/ui/Collapse";
import { useChatStore } from "../../../stores/chatStore";
import { SIDEBAR_DRAWER_BODY_CLASS } from "./constants";
import {
  SIDEBAR_DRAWER_BODY_CURRENT_CLASS,
  SIDEBAR_DRAWER_CURRENT_CLASS,
  SidebarActiveDrawerContext,
  SidebarCurrentBlockContext,
} from "./sidebarCurrentBlock";
import { ProjectFolderTree } from "./ProjectFolderTree";
import { SidebarFolderModal } from "./SidebarFolderModal";
import { SidebarThreadList } from "./SidebarThreadList";
import { WorkspaceDrawerHeader } from "./WorkspaceDrawerHeader";
import type { WorkspaceDrawerProject } from "./workspaceDrawerProject";
import { useSidebarFolders } from "../../../features/chat/sidebarFolders/useSidebarFolders";
import { sidebarFolderSortListProps } from "../../../features/chat/sidebarFolders/useSidebarFolderSort";
import { SidebarSelectionContext } from "../../../features/chat/sidebarSelection/sidebarSelectionContext";
import type { WorkspaceSortBinding } from "../../../features/workspace-order/useWorkspaceSortList";
import { WORKSPACE_SORT_SOURCE_CLASS } from "../../../features/workspace-order/constants";
import { CompositeMemberList } from "../../../features/chat/sidebarComposite/CompositeMemberList";
import { useMarkAllRead } from "../../../features/chat/sidebarRead/markThreadsRead";
import {
  useCompositeMembersShown,
  useCompositeMembersShownStore,
} from "../../../features/chat/sidebarComposite/compositeMembersShownStore";

export type { WorkspaceDrawerProject } from "./workspaceDrawerProject";

interface WorkspaceDrawerProps {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  threads: Thread[];
  activeThreadId: string | null;
  onCreateThread?: () => void;
  onSwitch: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, isPinned: boolean) => void;
  isRunning?: boolean;
  /** 项目 uuid；只有项目抽屉传，用来挂子级抽屉。 */
  workspaceUuid?: string;
  /** 与 `drawerKeyForThread` 同一套的抽屉 key，用来判断「当前块」；项目抽屉不传时取 uuid。 */
  drawerKey?: string;
  /** 标题后的弱化附注（如暂留的已归档当前项目）。 */
  titleNote?: string;
  /** 叠在抽屉外层的额外 class（如暂留项目变淡）。 */
  className?: string;
  /** 替换非项目抽屉的标题图标（如 CI/CD）；项目抽屉始终按项目类型画。 */
  icon?: ReactNode;
  /** 对话行标题后的附注（如 CI/CD 对话所属项目名）。 */
  threadMeta?: (thread: Thread) => string | undefined;
  /** 项目拖动排序：只有项目抽屉传，标题行即拖动手柄。 */
  sort?: WorkspaceSortBinding;
  project?: WorkspaceDrawerProject;
}

export function WorkspaceDrawer({
  title,
  expanded,
  onToggle,
  threads,
  activeThreadId,
  onCreateThread,
  onSwitch,
  onDelete,
  onRename,
  onTogglePin,
  isRunning = false,
  icon,
  threadMeta,
  project,
  workspaceUuid,
  drawerKey,
  titleNote,
  className = "",
  sort,
}: WorkspaceDrawerProps) {
  const { t } = useTranslation("workspace");
  const activeDrawerKey = useContext(SidebarActiveDrawerContext);
  const ownKey = drawerKey ?? workspaceUuid;
  const isCurrent = activeDrawerKey !== null && ownKey !== undefined && activeDrawerKey === ownKey;
  // 收起的项目里也要看得出「有对话跑完了还没看」，与运行中可以同时成立。
  const hasUnread = useChatStore((s) =>
    threads.some((thread) => s.completedUnreadThreadIds.includes(thread.id)),
  );
  const markAllRead = useMarkAllRead(threads);
  const folderModel = useSidebarFolders(workspaceUuid, threads);
  // 非项目抽屉也能多选（只能批量删除），选区范围按抽屉实例区分。
  const drawerScopeId = useId();
  const drawerScope = useMemo(() => ({ scope: drawerScopeId }), [drawerScopeId]);
  const compositeMembers = project?.composite?.members;
  const membersShown = useCompositeMembersShown(workspaceUuid);
  const toggleMembers = useCompositeMembersShownStore((s) => s.toggle);

  const rowProps = useMemo(
    () => ({ activeThreadId, onSwitch, onDelete, onRename, onTogglePin }),
    [activeThreadId, onSwitch, onDelete, onRename, onTogglePin],
  );

  return (
    // 不加透明边框：1px 边框会把抽屉头与对话行整体右推 1px，图标中线就和一级导航对不齐了。
    // 当前块的描边用 inset ring（box-shadow），不占布局。
    <SidebarCurrentBlockContext.Provider value={isCurrent}>
      <div
        data-testid="workspace-drawer"
        data-current={isCurrent || undefined}
        className={`rounded-lg ${WORKSPACE_SORT_SOURCE_CLASS} ${isCurrent ? SIDEBAR_DRAWER_CURRENT_CLASS : ""} ${className}`}
        {...sort?.item}
      >
        <WorkspaceDrawerHeader
          title={title}
          count={threads.length}
          expanded={expanded}
          onToggle={onToggle}
          onCreateThread={onCreateThread}
          onNewFolder={project && workspaceUuid ? folderModel.actions.openCreate : undefined}
          isRunning={isRunning}
          hasUnread={hasUnread}
          icon={icon}
          project={project}
          workspaceUuid={workspaceUuid}
          sort={sort}
          isCurrent={isCurrent}
          titleNote={titleNote}
          onMarkAllRead={markAllRead}
          membersShown={membersShown}
          onToggleMembers={workspaceUuid ? () => toggleMembers(workspaceUuid) : undefined}
        />
        <Collapse open={expanded}>
          <div
            data-testid="workspace-drawer-body"
            className={`${SIDEBAR_DRAWER_BODY_CLASS} ${isCurrent ? SIDEBAR_DRAWER_BODY_CURRENT_CLASS : ""}`}
            {...(workspaceUuid ? sidebarFolderSortListProps(workspaceUuid) : undefined)}
          >
            {compositeMembers && (
              <Collapse open={membersShown}>
                <CompositeMemberList members={compositeMembers} />
              </Collapse>
            )}
            {workspaceUuid ? (
              <ProjectFolderTree
                workspaceUuid={workspaceUuid}
                threads={threads}
                folders={folderModel.folders}
                folderIdByThread={folderModel.folderIdByThread}
                expandedFolders={folderModel.expandedFolders}
                onToggleFolder={folderModel.actions.toggle}
                onEditFolder={folderModel.actions.openEdit}
                onTogglePinFolder={folderModel.actions.togglePin}
                onDeleteFolder={folderModel.actions.remove}
                onMoveThread={folderModel.actions.move}
                onDropThreadOnThread={folderModel.actions.openCreateFromDrop}
                onCreateFolderWith={folderModel.actions.openCreateWith}
                rowProps={rowProps}
                threadMeta={threadMeta}
              />
            ) : (
              <SidebarSelectionContext.Provider value={drawerScope}>
                <SidebarThreadList
                  threads={threads}
                  rowProps={rowProps}
                  emptyText={t("sidebar.emptyThreads")}
                  threadMeta={threadMeta}
                  className="space-y-0.5"
                />
              </SidebarSelectionContext.Provider>
            )}
          </div>
        </Collapse>
        {folderModel.editor && (
          <SidebarFolderModal
            key={folderModel.editor.folderId ?? "new"}
            editor={folderModel.editor}
            onSave={folderModel.actions.saveEditor}
            onClose={folderModel.actions.closeEditor}
          />
        )}
      </div>
    </SidebarCurrentBlockContext.Provider>
  );
}
