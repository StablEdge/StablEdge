/**
 * 侧栏空白处右键菜单：「全部标为已读」，覆盖侧栏里看得到的全部对话（已归档隐藏的不算）。
 * 对话行、抽屉头的右键菜单会 stopPropagation，冒泡到滚动区的都算空白处；输入框里保留原生菜单。
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCheck } from "../../../shared/ui/icons";
import { SidebarContextMenu } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { useSidebarContextMenu } from "../../../components/Layout/workspaceSidebar/useSidebarContextMenu";
import { useMarkAllRead } from "./markThreadsRead";

const MENU_ICON_SIZE = 13;

function isTextInput(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea") !== null)
  );
}

export function useSidebarBlankMenu(threads: readonly { id: string }[]): {
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  menu: ReactNode;
} {
  const { t } = useTranslation("workspace");
  const menu = useSidebarContextMenu();
  const markAllRead = useMarkAllRead(threads);
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (isTextInput(event.target)) return;
    menu.openFromEvent(event);
  };
  return {
    onContextMenu,
    menu: (
      <SidebarContextMenu
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          {
            key: "markAllRead",
            icon: <CheckCheck size={MENU_ICON_SIZE} />,
            label: t("sidebar.markAllRead"),
            onSelect: () => markAllRead?.(),
            disabled: !markAllRead,
            title: markAllRead ? undefined : t("sidebar.markAllReadNone"),
          },
        ]}
      />
    ),
  };
}
