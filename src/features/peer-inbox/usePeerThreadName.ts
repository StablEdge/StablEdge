import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { reservedSenderLabelKey } from "./reservedSender";

/** 对话的实时标题；对话不在本窗口列表里（已删除或未同步）时为 `undefined`。 */
export function useLiveThreadTitle(threadId: string | null | undefined): string | undefined {
  return useChatStore((state) =>
    threadId ? state.threads.find((thread) => thread.id === threadId)?.title : undefined,
  );
}

/**
 * 显示用的对话名：宿主保留的发件方用固定名字（`reserved`，不是对话）；否则优先实时标题，
 * 取不到时用快照并标「已删除」。
 */
export function usePeerThreadName(
  threadId: string | null | undefined,
  snapshotTitle?: string,
): { name: string; deleted: boolean; reserved: boolean } {
  const { t } = useTranslation("chat");
  const live = useLiveThreadTitle(threadId);
  const reservedKey = reservedSenderLabelKey(threadId);
  if (reservedKey) return { name: t(reservedKey), deleted: false, reserved: true };
  if (live !== undefined) {
    return { name: live || t("peer.untitled"), deleted: false, reserved: false };
  }
  const fallback = snapshotTitle || t("peer.untitled");
  return { name: t("peer.deletedName", { name: fallback }), deleted: true, reserved: false };
}
