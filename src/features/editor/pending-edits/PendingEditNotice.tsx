import { GitBranch, MessageSquare } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { useChatStore } from "../../../stores/chatStore";
import { EDIT_ORIGIN, PENDING_NOTICE_ICON_SIZE } from "./constants";
import type { PendingEditTarget } from "./usePendingEditTarget";

interface PendingEditNoticeProps {
  target: PendingEditTarget;
  /** 文件相对 git HEAD 有改动（只有这时才提示「不在任何对话的待审列表里」）。 */
  headChanged: boolean;
}

/**
 * 编辑器顶部的改动归属提示：改动挂在别的对话名下时说明来源并给出跳转；只相对 HEAD 时
 * 说明它不在任何对话的待审列表里，免得只剩行号槽色条被误以为已经保留。
 */
export function PendingEditNotice({ target, headChanged }: PendingEditNoticeProps) {
  const { t } = useTranslation("editor");
  if (target.origin === EDIT_ORIGIN.OTHER && target.switchThreadId) {
    const switchTo = target.switchThreadId;
    return (
      <InlineAlert
        tone="info"
        role="status"
        data-testid="pending-edit-notice-other"
        className="mx-2 my-1"
        icon={<MessageSquare size={PENDING_NOTICE_ICON_SIZE} />}
        actions={
          <button
            type="button"
            onClick={() => useChatStore.getState().switchThread(switchTo)}
            className="rounded px-1.5 py-0.5 text-caption text-info hover:bg-surface-hover"
          >
            {t("file.pendingOtherJump")}
          </button>
        }
      >
        {t("file.pendingOtherNotice", { name: target.ownerLabel ?? "" })}
      </InlineAlert>
    );
  }
  if (target.origin === EDIT_ORIGIN.NONE && !target.loading && headChanged) {
    return (
      <InlineAlert
        tone="neutral"
        role="status"
        data-testid="pending-edit-notice-head"
        className="mx-2 my-1"
        icon={<GitBranch size={PENDING_NOTICE_ICON_SIZE} />}
      >
        {t("file.pendingHeadNotice")}
      </InlineAlert>
    );
  }
  return null;
}
