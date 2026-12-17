/**
 * 置顶与项目改名（docs/手机随行配对方案.md §6.11）：与桌面侧栏同一份数据。
 * - 对话置顶：`thread.isPinned`（`toggleThreadPin`）；项目置顶：`workspace.is_pinned`（`setProjectPinned`）；
 * - 侧栏分组帧（`folder.*`、`conversation.move`）不到这里：宿主在登记点截下、直接写 user.db
 *   （`mobile/business/organize.rs`），桌面侧栏的分组镜像随 `folders_changed` 重读。
 * 项目列表（含置顶与分组）变了推 `projects.changed`。
 */
import type { MobileAck } from "../../api/mobile";
import { visibleWorkspaces } from "../../entities/workspace/visibleWorkspaces";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { MANAGE_TYPES, handleManage } from "./bridgeManage";
import { findThread } from "./bridgeView";
import { projectsOf, type MobileProject } from "./snapshot";

const OWN_TYPES = ["conversation.pin", "project.pin", "project.rename"];

/** 这里接的全部帧（含转给 bridgeManage 的）；桌面处理完排一次推送。 */
export const PROJECT_TYPES: ReadonlySet<string> = new Set([...OWN_TYPES, ...MANAGE_TYPES]);

let sentProjects = "";

/** 当前项目列表（不含已归档项目）；同时记为已发基线（快照用）。分组是宿主镜像，按宿主显示顺序。 */
export function currentProjects(): MobileProject[] {
  // 侧栏没展开过时分组镜像还没拉：先拉一次（拉过直接返回），拉完 store 变化会再排一次推送。
  void useSidebarFolderStore.getState().ensureLoaded();
  const workspaces = visibleWorkspaces(useWorkspaceStore.getState().state?.workspaces ?? []);
  const projects = projectsOf(
    workspaces,
    useChatStore.getState().threads,
    useSidebarFolderStore.getState().foldersByWorkspace,
  );
  sentProjects = JSON.stringify(projects);
  return projects;
}

/** 项目列表与上次发出的不同：返回新列表（并记为基线），否则 null。 */
export function changedProjects(): MobileProject[] | null {
  const before = sentProjects;
  const projects = currentProjects();
  return sentProjects === before ? null : projects;
}

function workspaceExists(uuid: string): boolean {
  return (useWorkspaceStore.getState().state?.workspaces ?? []).some((ws) => ws.uuid === uuid);
}

export async function handleProjects(type: string, body: Body): Promise<MobileAck> {
  const pinned = body.pinned;
  switch (type) {
    case "conversation.pin": {
      const thread = findThread(str(body.conversation_id));
      if (!thread) return fail(ACK.NOT_FOUND);
      if (typeof pinned !== "boolean") return fail(ACK.BAD_REQUEST);
      // 桌面不拒绝第 11 条：每个列表只把最近更新的 10 条置顶排在前面，其余照常排。
      if (Boolean(thread.isPinned) !== pinned) {
        await useChatStore.getState().toggleThreadPin(thread.id, pinned);
      }
      return { ok: true };
    }
    case "project.pin": {
      const projectId = str(body.project_id);
      if (!workspaceExists(projectId)) return fail(ACK.NOT_FOUND);
      if (typeof pinned !== "boolean") return fail(ACK.BAD_REQUEST);
      await useWorkspaceStore.getState().setProjectPinned(projectId, pinned);
      return { ok: true };
    }
    case "project.rename": {
      const projectId = str(body.project_id);
      if (!workspaceExists(projectId)) return fail(ACK.NOT_FOUND);
      const name = str(body.name).trim();
      if (!name) return fail(ACK.BAD_REQUEST, "name is empty");
      await useWorkspaceStore.getState().renameProject(projectId, name);
      return { ok: true };
    }
    default:
      return handleManage(type, body);
  }
}

export function resetOrganizeForTest(): void {
  sentProjects = "";
}
