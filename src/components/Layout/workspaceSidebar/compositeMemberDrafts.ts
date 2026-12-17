import type {
  CompositeMemberInfo,
  CompositeMemberInput,
  WorkspaceInfo,
} from "../../../generated/commands";
import { COMPOSITE_MAX_MEMBERS, WORKSPACE_KIND_COMPOSITE } from "./constants";
import type { CompositeMemberDraft } from "./newProjectModalModel";

export type CompositeMemberDrafts = Record<string, CompositeMemberDraft>;

/**
 * 可以进联调组的项目：本地与 SSH 项目都行，联调组自己不行（不允许嵌套）。
 *
 * 新建与改成员共用同一份候选口径——两边若各算各的，用户会遇到「创建时能选、编辑时选不了」
 * 这种没道理的差别。
 */
export function compositeCandidates(workspaces: WorkspaceInfo[]): WorkspaceInfo[] {
  return workspaces.filter((workspace) => workspace.kind !== WORKSPACE_KIND_COMPOSITE);
}

/** 勾选 / 取消某个成员；已达上限时忽略新增（保持原状而不是静默替换掉别人）。 */
export function toggleMemberDraft(
  drafts: CompositeMemberDrafts,
  uuid: string,
  candidates: WorkspaceInfo[],
): CompositeMemberDrafts {
  const current = drafts[uuid];
  const selected = !(current?.selected ?? false);
  const selectedCount = candidates.filter((workspace) => drafts[workspace.uuid]?.selected).length;
  if (selected && selectedCount >= COMPOSITE_MAX_MEMBERS) return drafts;
  return { ...drafts, [uuid]: { selected, roleDescription: current?.roleDescription ?? "" } };
}

/** 改某个成员的职责描述（未勾选的也能先填，勾上即生效）。 */
export function setMemberRoleDraft(
  drafts: CompositeMemberDrafts,
  uuid: string,
  roleDescription: string,
): CompositeMemberDrafts {
  return {
    ...drafts,
    [uuid]: { selected: drafts[uuid]?.selected ?? false, roleDescription },
  };
}

/** 用现有成员清单初始化草稿（编辑弹窗打开时）。 */
export function draftsFromMembers(members: CompositeMemberInfo[]): CompositeMemberDrafts {
  const drafts: CompositeMemberDrafts = {};
  for (const member of members) {
    drafts[member.workspace_uuid] = { selected: true, roleDescription: member.role_description };
  }
  return drafts;
}

/**
 * 草稿 → 提交给宿主的成员清单，顺序即最终 position。
 *
 * 留在组里的成员保持原有次序，新加的排在后面：宿主把排序第一项的路径写进组 workspace 的
 * `path`，若每次都按候选列表重排，改一次职责描述就可能把激活目录换到另一个项目上。
 */
export function orderedMemberInputs(
  drafts: CompositeMemberDrafts,
  candidates: WorkspaceInfo[],
  previousOrder: readonly string[] = [],
): CompositeMemberInput[] {
  const selected = new Set(
    candidates.filter((workspace) => drafts[workspace.uuid]?.selected).map((w) => w.uuid),
  );
  const kept = previousOrder.filter((uuid) => selected.has(uuid));
  const added = candidates
    .map((workspace) => workspace.uuid)
    .filter((uuid) => selected.has(uuid) && !kept.includes(uuid));
  return [...kept, ...added].map((uuid) => ({
    workspace_uuid: uuid,
    // 别名沿用成员项目的登记名：改名入口在项目本身，组内不再维护第二份。
    name: null,
    role_description: drafts[uuid]?.roleDescription.trim() ?? "",
  }));
}
