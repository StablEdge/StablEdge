import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useChatStore } from "../../../stores/chatStore";
import type { TabMenuAnchor } from "../../../shared/ui/TabContextMenu";
import type { SidebarMenuEntry } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { masterSlaveMenuEntries } from "./masterSlaveMenuEntries";

/** 左栏对话行追加菜单项的生成函数：右键时按行的对话与右键坐标调用。 */
export type SidebarExtraMenuEntries = (
  threadId: string,
  anchor: TabMenuAnchor,
) => SidebarMenuEntry[];

/**
 * 左栏对话行右键菜单里的主从几项：判断与动作全部沿用标签菜单的 `masterSlaveMenuEntries`，
 * 这里只换成侧栏菜单的形状（分隔线转 `null`，不可用的项直接省略），并在最前面补一条分隔线。
 *
 * 二级界面（解除全部确认、选择主对话列表）由各标签栏里的 `MasterSlaveDialogs` 按 ownerId 渲染；
 * 左栏没有自己的标签栏，就交给当前聚焦的那一栏来弹。
 */
export function sidebarMasterSlaveEntries(
  threadId: string,
  anchor: TabMenuAnchor,
  t: TFunction<"chat">,
): SidebarMenuEntry[] {
  const ownerId = useChatStore.getState().focusedChatGroupId;
  const items = masterSlaveMenuEntries(ownerId, threadId, anchor, t).map(
    (entry): SidebarMenuEntry => {
      if (entry === "divider") return null;
      if (entry.disabled) return false;
      return {
        key: entry.key,
        icon: entry.icon ?? null,
        label: entry.label,
        onSelect: entry.onSelect,
      };
    },
  );
  return items.some(Boolean) ? [null, ...items] : [];
}

/** 引用稳定的生成函数，传给 `SidebarThreadItem` 不会打破它的 memo。 */
export function useSidebarMasterSlaveEntries(): SidebarExtraMenuEntries {
  const { t } = useTranslation("chat");
  return useCallback(
    (threadId: string, anchor: TabMenuAnchor) => sidebarMasterSlaveEntries(threadId, anchor, t),
    [t],
  );
}
