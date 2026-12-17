/**
 * fork 相关的右键菜单项（Q345）：挂在原对话下的 fork →「释放为独立对话」；
 * 已释放、且原对话还在这一列里的 →「放回原对话下」。经 SidebarThreadItem 的 extraMenuEntries 追加，
 * 不改对话行自己的菜单构建。
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { CornerUpLeft, SquareArrowOutUpRight } from "../../../shared/ui/icons";
import type { Thread } from "../../../entities/chat/types";
import type { SidebarMenuEntry } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import type { MenuAnchor } from "../../../components/Layout/workspaceSidebar/useSidebarContextMenu";
import { canRestoreFork, type ReleasedForks } from "./forkTree";
import { useForkReleaseStore } from "./forkReleaseStore";

const MENU_ICON_SIZE = 13;

type MenuEntriesFn = (threadId: string, anchor: MenuAnchor) => SidebarMenuEntry[];

/** `kidParents`：这一列里挂在原对话下的 fork → 它的原对话 id。 */
export function useForkMenuEntries(
  threads: readonly Thread[],
  kidParents: ReadonlyMap<string, string>,
  released: ReleasedForks,
  base?: MenuEntriesFn,
): MenuEntriesFn {
  const { t } = useTranslation("workspace");
  const release = useForkReleaseStore((s) => s.release);
  const restore = useForkReleaseStore((s) => s.restore);
  return useCallback(
    (threadId, anchor) => {
      const own: SidebarMenuEntry[] = [];
      const parentId = kidParents.get(threadId);
      if (parentId) {
        own.push({
          key: "forkRelease",
          icon: <SquareArrowOutUpRight size={MENU_ICON_SIZE} />,
          label: t("sidebar.forkRelease"),
          onSelect: () => release(threadId, parentId),
        });
      } else if (canRestoreFork(threadId, threads, released)) {
        own.push({
          key: "forkRestore",
          icon: <CornerUpLeft size={MENU_ICON_SIZE} />,
          label: t("sidebar.forkRestore"),
          onSelect: () => restore(threadId),
        });
      }
      return [...(own.length > 0 ? [null, ...own] : []), ...(base?.(threadId, anchor) ?? [])];
    },
    [base, kidParents, release, released, restore, t, threads],
  );
}
