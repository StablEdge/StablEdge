import type { TFunction } from "i18next";
import { ChevronsDownUp, ChevronsUpDown, Layers, XSquare } from "../../../shared/ui/icons";
import type { ChatState } from "../../../stores/chatState";
import type { TabMenuEntry } from "../../../shared/ui/TabContextMenu";
import { foldBlockReason, idleFoldableIds } from "./tabFoldRules";
import { foldTabs, restoreFolded } from "./tabFoldActions";
import { useTabFoldStore } from "./tabFoldStore";
import { idleClosableIds } from "../tab-idle/tabIdleRules";
import { closeIdleTabs } from "../tab-idle/tabIdleActions";

const MENU_ICON_SIZE = 14;

/** 对话标签右键菜单里的收起 / 展开三项；不能收起时在右侧写明原因。 */
export function tabFoldMenuEntries(
  chat: ChatState,
  groupId: string,
  tabId: string,
  t: TFunction<"workspace">,
): TabMenuEntry[] {
  const blocked = foldBlockReason(chat, groupId, tabId);
  const idle = idleFoldableIds(chat, groupId);
  const closable = idleClosableIds(chat, groupId);
  const folded = useTabFoldStore.getState().foldedIds;
  const entries: TabMenuEntry[] = [
    {
      key: "foldThis",
      label: t("tabMenu.foldThis"),
      icon: <ChevronsDownUp size={MENU_ICON_SIZE} />,
      hint: blocked ? t(`tabMenu.foldBlocked.${blocked}`) : undefined,
      disabled: blocked !== null,
      onSelect: () => foldTabs(groupId, [tabId]),
    },
    {
      key: "foldIdle",
      label: t("tabMenu.foldIdle"),
      icon: <Layers size={MENU_ICON_SIZE} />,
      hint: t("tabMenu.foldIdleCount", { count: idle.length }),
      disabled: idle.length === 0,
      onSelect: () => foldTabs(groupId, idle),
    },
    {
      key: "closeIdle",
      label: t("tabMenu.closeIdle"),
      icon: <XSquare size={MENU_ICON_SIZE} />,
      hint: t("tabMenu.foldIdleCount", { count: closable.length }),
      disabled: closable.length === 0,
      onSelect: () => void closeIdleTabs(groupId, closable),
    },
  ];
  if (folded.length > 0) {
    entries.push({
      key: "unfoldAll",
      label: t("tabMenu.unfoldAll"),
      icon: <ChevronsUpDown size={MENU_ICON_SIZE} />,
      hint: t("tabMenu.foldIdleCount", { count: folded.length }),
      onSelect: () => restoreFolded(groupId, [...folded]),
    });
  }
  return entries;
}
