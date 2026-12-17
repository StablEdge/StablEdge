import type { TFunction } from "i18next";
import { ArrowLeftRight, Crown, Link2, Unlink } from "../../../shared/ui/icons";
import type { TabMenuAnchor, TabMenuEntry } from "../../../shared/ui/TabContextMenu";
import { isMaster, masterOf } from "./threadLinkModel";
import { useThreadLinkStore } from "./threadLinkStore";
import { useMasterSlaveDialogStore } from "./masterSlaveDialogStore";

const MENU_ICON_SIZE = 14;

/**
 * 对话标签右键菜单里的主从几项：从对话「改设为主对话」「解除从属」，主对话「解除全部从属」
 * （确认后执行），任意对话「设为…的从对话」（打开可键盘操作的选择列表）。
 */
export function masterSlaveMenuEntries(
  ownerId: string,
  threadId: string,
  anchor: TabMenuAnchor,
  t: TFunction<"chat">,
): TabMenuEntry[] {
  const store = useThreadLinkStore.getState();
  const entries: TabMenuEntry[] = [];
  if (masterOf(store.groups, threadId)) {
    entries.push(
      {
        key: "msPromote",
        label: t("masterSlave.menu.promote"),
        icon: <Crown size={MENU_ICON_SIZE} />,
        onSelect: () => void useThreadLinkStore.getState().promote(threadId),
      },
      {
        key: "msUnlink",
        label: t("masterSlave.menu.unlink"),
        icon: <Unlink size={MENU_ICON_SIZE} />,
        onSelect: () => void useThreadLinkStore.getState().unlink(threadId),
      },
    );
  }
  if (isMaster(store.groups, threadId)) {
    entries.push({
      key: "msUnlinkAll",
      label: t("masterSlave.menu.unlinkAll"),
      icon: <ArrowLeftRight size={MENU_ICON_SIZE} />,
      onSelect: () => useMasterSlaveDialogStore.getState().askUnlinkAll(ownerId, threadId),
    });
  }
  entries.push({
    key: "msLinkTo",
    label: t("masterSlave.menu.linkTo"),
    icon: <Link2 size={MENU_ICON_SIZE} />,
    disabled: isMaster(store.groups, threadId),
    onSelect: () =>
      useMasterSlaveDialogStore
        .getState()
        .openLinkPicker(ownerId, { threadId, x: anchor.x, y: anchor.y }),
  });
  return entries;
}
