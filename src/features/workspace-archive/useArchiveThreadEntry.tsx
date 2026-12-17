/**
 * 对话行右键「归档对话」：正在运行时置灰，悬停说明「对话正在运行，结束后再归档」。
 * 只在菜单打开时订阅运行状态，免得侧栏每一行都跟着流状态重渲。
 */
import type { TFunction } from "i18next";
import { Archive } from "../../shared/ui/icons";
import type { SidebarMenuItem } from "../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { useChatStore } from "../../stores/chatStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";
import { archiveThreads } from "./archiveActions";

const MENU_ICON_SIZE = 13;

export function useArchiveThreadEntry(
  thread: { id: string },
  displayTitle: string,
  menuOpen: boolean,
  t: TFunction<"workspace">,
): SidebarMenuItem {
  const streaming = useChatStore((s) => menuOpen && Boolean(s.streamingByThread[thread.id]));
  const remoteBusy = useRemoteTurnStore((s) => menuOpen && Boolean(s.busyThreads[thread.id]));
  const running = streaming || remoteBusy;
  return {
    key: "archive",
    icon: <Archive size={MENU_ICON_SIZE} />,
    label: t("thread.archive"),
    onSelect: () => void archiveThreads([{ id: thread.id, title: displayTitle }]),
    disabled: running,
    title: running ? t("thread.archiveRunningHint") : undefined,
  };
}
