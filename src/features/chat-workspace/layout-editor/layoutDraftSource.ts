import { profileRoot, type CustomLayoutProfile } from "../../../stores/workspaceLayoutProfiles";
import {
  OFFICIAL_WORKSPACE_LAYOUT_IDS,
  officialPaneHidden,
  officialWorkspaceLayout,
} from "../../../stores/workspaceLayoutPresets";
import type { WorkspaceNode } from "../../../stores/workspaceLayoutTree";
import type { ChatPaneHiddenFlags } from "../chatPaneVisibility";
import type { LayoutDraftSource } from "./layoutDraftOps";

function sameLayout(
  root: WorkspaceNode,
  hidden: ChatPaneHiddenFlags,
  otherRoot: WorkspaceNode,
  otherHidden: ChatPaneHiddenFlags,
): boolean {
  // 显隐逐键比：两边对象的键序不一定相同，不能直接序列化比较。
  const keys = Object.keys(hidden) as (keyof ChatPaneHiddenFlags)[];
  return (
    keys.every((key) => hidden[key] === otherHidden[key]) &&
    JSON.stringify(root) === JSON.stringify(otherRoot)
  );
}

/**
 * 进入编辑页时，找出当前真实布局恰好等于哪套预设，让预设条一打开就点亮它。
 *
 * 只认结构与显隐完全一致的；拖过比例或挪过位置就不算，此时没有预设被点亮。
 */
export function detectDraftSource(
  root: WorkspaceNode,
  hidden: ChatPaneHiddenFlags,
  profiles: readonly CustomLayoutProfile[],
): LayoutDraftSource {
  for (const id of OFFICIAL_WORKSPACE_LAYOUT_IDS) {
    if (sameLayout(root, hidden, officialWorkspaceLayout(id), officialPaneHidden(id))) {
      return { kind: "official", id };
    }
  }
  for (const profile of profiles) {
    const profileTree = profileRoot(profile);
    if (!profileTree) continue;
    if (sameLayout(root, hidden, profileTree, profile.panes?.hidden ?? hidden)) {
      return { kind: "custom", id: profile.id };
    }
  }
  return null;
}
