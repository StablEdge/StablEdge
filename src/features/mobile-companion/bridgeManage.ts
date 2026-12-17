/**
 * 侧栏右键菜单里改对话 / 项目本身的操作（docs/手机随行配对方案.md §6.12）：改名、删除、
 * 分叉到工作树、删项目、转联调组。都走桌面侧栏同一个 store 动作；手机先弹确认，桌面不再确认。
 */
import type { MobileAck } from "../../api/mobile";
import type { ConvertMemberInput, NestedGitCandidateInfo } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { USER_THREAD_DELETE } from "../../stores/chatActions/threadConstants";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  COMPOSITE_MAX_MEMBERS,
  COMPOSITE_MIN_MEMBERS,
} from "../../components/Layout/workspaceSidebar/constants";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { forkWhole } from "./bridgeSend";
import { findThread } from "./bridgeView";

export const MANAGE_TYPES: ReadonlySet<string> = new Set([
  "conversation.rename",
  "conversation.delete",
  "conversation.fork_worktree",
  "project.delete",
  "project.convert_candidates",
  "project.convert_coordination",
]);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function workspaceOf(uuid: string) {
  return (useWorkspaceStore.getState().state?.workspaces ?? []).find((ws) => ws.uuid === uuid);
}

/** 候选仓库给手机的 id：相对项目根的路径（根本身为 "."），不外发本机绝对路径。 */
function candidateId(root: string, candidate: NestedGitCandidateInfo): string {
  if (candidate.is_workspace_root || candidate.path === root) return ".";
  const rel = candidate.path.startsWith(root) ? candidate.path.slice(root.length) : candidate.path;
  return rel.replace(/^[\\/]+/, "") || ".";
}

async function detect(projectId: string) {
  const ws = workspaceOf(projectId);
  if (!ws) return fail(ACK.NOT_FOUND);
  if (ws.kind !== "local") {
    return fail(ACK.BAD_REQUEST, "only local projects can become a coordination group");
  }
  try {
    return await useWorkspaceStore.getState().detectNestedGit(projectId);
  } catch (error) {
    return fail(ACK.REJECTED, errorText(error));
  }
}

async function convertCandidates(body: Body): Promise<MobileAck> {
  const detection = await detect(str(body.project_id));
  if ("ok" in detection) return detection;
  return {
    ok: true,
    body: {
      can_convert: detection.can_convert,
      reason: detection.reason,
      min: COMPOSITE_MIN_MEMBERS,
      max: COMPOSITE_MAX_MEMBERS,
      candidates: detection.candidates.map((candidate) => ({
        id: candidateId(detection.workspace_path, candidate),
        name: candidate.name,
        is_root: candidate.is_workspace_root,
      })),
    },
  };
}

/** 不带 `members` 时与桌面弹窗的默认一样：全部候选都选上。 */
async function convertCoordination(body: Body): Promise<MobileAck> {
  const projectId = str(body.project_id);
  const detection = await detect(projectId);
  if ("ok" in detection) return detection;
  if (!detection.can_convert) {
    return fail(ACK.BAD_REQUEST, detection.reason || "this project cannot be converted");
  }
  const byId = new Map(
    detection.candidates.map((c) => [candidateId(detection.workspace_path, c), c]),
  );
  const picked = Array.isArray(body.members)
    ? body.members.map((item) => (item && typeof item === "object" ? item : {}) as Body)
    : [...byId.keys()].map((id) => ({ id }) as Body);
  const members: ConvertMemberInput[] = [];
  for (const item of picked) {
    const candidate = byId.get(str(item.id));
    if (!candidate) return fail(ACK.BAD_REQUEST, `unknown member: ${str(item.id)}`);
    members.push({
      path: candidate.path,
      name: candidate.name,
      role_description: str(item.role).trim(),
    });
  }
  if (members.length < COMPOSITE_MIN_MEMBERS || members.length > COMPOSITE_MAX_MEMBERS) {
    return fail(
      ACK.BAD_REQUEST,
      `pick ${COMPOSITE_MIN_MEMBERS} to ${COMPOSITE_MAX_MEMBERS} repositories`,
    );
  }
  try {
    await useWorkspaceStore.getState().convertToComposite(projectId, members);
    return { ok: true };
  } catch (error) {
    return fail(ACK.REJECTED, errorText(error));
  }
}

/** 与侧栏确认删除项目一样：删项目、清分组，再删项目里的所有对话。 */
async function deleteProject(projectId: string): Promise<MobileAck> {
  if (!workspaceOf(projectId)) return fail(ACK.NOT_FOUND);
  const chat = useChatStore.getState();
  const threadIds = chat.threads
    .filter((thread) => thread.workspaceUuid === projectId)
    .map((thread) => thread.id);
  try {
    await useWorkspaceStore.getState().deleteProject(projectId);
    useSidebarFolderStore.getState().forgetWorkspace(projectId); // 库里的随删项目由宿主清
    await Promise.all(threadIds.map((id) => chat.deleteThread(id)));
    return { ok: true };
  } catch (error) {
    return fail(ACK.REJECTED, errorText(error));
  }
}

export async function handleManage(type: string, body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  switch (type) {
    case "conversation.rename": {
      if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
      const title = str(body.title).trim();
      if (!title) return fail(ACK.BAD_REQUEST, "title is empty");
      await useChatStore.getState().renameThread(threadId, title);
      return { ok: true };
    }
    case "conversation.delete":
      if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
      await useChatStore.getState().deleteThread(threadId, USER_THREAD_DELETE);
      return { ok: true };
    case "conversation.fork_worktree":
      return forkWhole(threadId, true);
    case "project.delete":
      return deleteProject(str(body.project_id));
    case "project.convert_candidates":
      return convertCandidates(body);
    case "project.convert_coordination":
      return convertCoordination(body);
    default:
      return fail(ACK.BAD_REQUEST, "unsupported");
  }
}
