/**
 * 左栏项目抽屉列表（自 ChatSidebar 拆出）：按项目顺序渲染抽屉，
 * 并把跨项目主从组行插在置顶项目之后、普通项目之前。
 */
import { useEffect } from "react";
import type { Thread } from "../../../../entities/chat/types";
import type { CompositeMemberInfo, WorkspaceInfo } from "../../../../generated/commands";
import { WorkspaceDrawer } from "../../../../components/Layout/workspaceSidebar/WorkspaceDrawer";
import type { SidebarThreadRowProps } from "../../../../components/Layout/workspaceSidebar/sidebarRowTypes";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_LOCAL,
  WORKSPACE_KIND_SSH,
} from "../../../../components/Layout/workspaceSidebar/constants";
import { useCompositeMembersShownStore } from "../../sidebarComposite/compositeMembersShownStore";
import type { WorkspaceSortList } from "../../../workspace-order/useWorkspaceSortList";
import { archiveProject, restoreProject } from "../../../workspace-archive/archiveActions";
import { ARCHIVE_KEPT_DRAWER_CLASS } from "../../../workspace-archive/constants";
import { startRelocate } from "../../../workspace-relocate/relocateFlow";
import { WorkspaceRelocateHost } from "../../../workspace-relocate/WorkspaceRelocateHost";
import { orderLinkGroupsAmongProjects, type CrossLinkGroup } from "./groupThreadsByLink";
import { MasterSlaveGroupRow } from "./MasterSlaveGroupRow";

export interface ProjectDrawerListProps {
  workspaces: readonly WorkspaceInfo[];
  threadsByWorkspace: ReadonlyMap<string, Thread[]>;
  crossGroups: readonly CrossLinkGroup[];
  expanded: Readonly<Record<string, boolean>>;
  onToggleDrawer: (key: string) => void;
  sortList: WorkspaceSortList;
  rowProps: SidebarThreadRowProps;
  isRunning: (threads: Thread[]) => boolean;
  onCreateThread: (workspaceUuid: string) => void;
  onSetPinned: (workspaceUuid: string, pinned: boolean) => void;
  onRename: (workspaceUuid: string, name: string) => void;
  /** 「删除项目…」：侧栏打开 `workspace-delete/DeleteProjectDialog`。 */
  onRequestDelete: (workspace: WorkspaceInfo) => void;
  onConvertToComposite: (workspaceUuid: string) => void;
  sshStatusByProfile: Readonly<Record<string, string>>;
  onEditSshConnection: (profileId: string) => void;
  compositeMembers: Readonly<Record<string, CompositeMemberInfo[]>>;
  onEditMembers: (workspaceUuid: string, name: string) => void;
  /** 暂留的已归档当前项目（变淡、标题后加 `keptNote`、菜单换成恢复）。 */
  keptArchivedUuid?: string | null;
  keptNote?: string;
}

const NO_THREADS: Thread[] = [];

export function ProjectDrawerList(props: ProjectDrawerListProps) {
  const entries = orderLinkGroupsAmongProjects(props.workspaces, props.crossGroups);
  const pruneMembersShown = useCompositeMembersShownStore((s) => s.prune);
  // 项目删除后丢掉它的小眼睛记录；列表为空多半是还没加载，store 里会跳过。
  useEffect(() => {
    pruneMembersShown(new Set(props.workspaces.map((ws) => ws.uuid)));
  }, [props.workspaces, pruneMembersShown]);
  return (
    <>
      {entries.map((entry) =>
        entry.kind === "link" ? (
          <MasterSlaveGroupRow
            key={`link:${entry.link.master.id}`}
            link={entry.link}
            rowProps={props.rowProps}
          />
        ) : (
          <ProjectDrawer key={entry.workspace.uuid} ws={entry.workspace} list={props} />
        ),
      )}
      <WorkspaceRelocateHost />
    </>
  );
}

function ProjectDrawer({ ws, list }: { ws: WorkspaceInfo; list: ProjectDrawerListProps }) {
  const projectThreads = list.threadsByWorkspace.get(ws.uuid) ?? NO_THREADS;
  const sshProfileId = ws.ssh_profile_id;
  const kept = list.keptArchivedUuid === ws.uuid;
  const target = { uuid: ws.uuid, name: ws.name };
  // 只有本地项目会报 unavailable（目录不在），重定位也只支持本地项目（契约 §8-3）。
  const missing = ws.kind === WORKSPACE_KIND_LOCAL && ws.availability === "unavailable";
  return (
    <WorkspaceDrawer
      title={ws.name}
      workspaceUuid={ws.uuid}
      titleNote={kept ? list.keptNote : undefined}
      className={kept ? ARCHIVE_KEPT_DRAWER_CLASS : undefined}
      sort={list.sortList.bind(ws.uuid, ws.name)}
      expanded={list.expanded[ws.uuid] === true}
      onToggle={() => list.onToggleDrawer(ws.uuid)}
      threads={projectThreads}
      onCreateThread={() => list.onCreateThread(ws.uuid)}
      {...list.rowProps}
      isRunning={list.isRunning(projectThreads)}
      project={{
        isPinned: ws.is_pinned,
        availability: ws.availability,
        onTogglePin: () => list.onSetPinned(ws.uuid, !ws.is_pinned),
        onRename: (name) => list.onRename(ws.uuid, name),
        onDelete: () => list.onRequestDelete(ws),
        onConvertToComposite:
          ws.kind === WORKSPACE_KIND_LOCAL ? () => list.onConvertToComposite(ws.uuid) : undefined,
        onArchive: kept ? undefined : () => void archiveProject(target),
        onRestore: kept ? () => void restoreProject(target) : undefined,
        onRelocate: missing ? () => void startRelocate(target) : undefined,
        remote:
          ws.kind === WORKSPACE_KIND_SSH
            ? {
                status: sshProfileId ? (list.sshStatusByProfile[sshProfileId] ?? null) : null,
                onEditConnection: sshProfileId
                  ? () => list.onEditSshConnection(sshProfileId)
                  : undefined,
              }
            : undefined,
        composite:
          ws.kind === WORKSPACE_KIND_COMPOSITE
            ? {
                members: list.compositeMembers[ws.uuid] ?? null,
                onEditMembers: () => list.onEditMembers(ws.uuid, ws.name),
              }
            : undefined,
      }}
    />
  );
}
