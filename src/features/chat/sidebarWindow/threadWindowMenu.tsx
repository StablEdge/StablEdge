/**
 * 对话与窗口（0.4.7 多窗口，接口-B §4）：一个对话同一时间只在一个窗口打开。
 * - 行右键：对话在别的窗口开着 →「切换到所在窗口」；否则「在新窗口中打开」。
 * - 行上的「在另一窗口打开」标记见 `ThreadOtherWindowMark.tsx`。点击行照旧 switchThread，占用判断在 switchThread 里。
 */
import type { TFunction } from "i18next";
import { AppWindow, ExternalLink } from "../../../shared/ui/icons";
import type { SidebarMenuItem } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { focusThreadOwnerWindow, openThreadInNewWindow } from "../../multi-window/threadOwners";

const MENU_ICON_SIZE = 13;

export function threadWindowEntry(
  threadId: string,
  ownerWindow: string | null,
  t: TFunction<"workspace">,
): SidebarMenuItem {
  return ownerWindow
    ? {
        key: "focusOwnerWindow",
        icon: <AppWindow size={MENU_ICON_SIZE} />,
        label: t("thread.focusOwnerWindow"),
        onSelect: () => void focusThreadOwnerWindow(threadId),
      }
    : {
        key: "openInNewWindow",
        icon: <ExternalLink size={MENU_ICON_SIZE} />,
        label: t("thread.openInNewWindow"),
        onSelect: () => void openThreadInNewWindow(threadId),
      };
}
