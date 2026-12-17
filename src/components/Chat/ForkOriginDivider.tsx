import { Split } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ThreadForkOrigin } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";

export function useThreadForkOrigin(threadId: string | null): ThreadForkOrigin | null {
  return useChatStore((s) =>
    threadId ? (s.threads.find((thread) => thread.id === threadId)?.forkedFrom ?? null) : null,
  );
}

/** 分叉对话里分叉点下方的分隔线：说明上面的内容来自哪条对话，点击回到原对话。 */
export function ForkOriginDivider({ parentThreadId }: { parentThreadId: string }) {
  const { t } = useTranslation("chat");
  const parentTitle = useChatStore(
    (s) => s.threads.find((thread) => thread.id === parentThreadId)?.title,
  );
  const label =
    parentTitle === undefined
      ? t("fork.originDeleted")
      : t("fork.origin", { title: resolveThreadDisplayTitle(parentTitle) });

  return (
    <div
      className="flex items-center gap-3 text-caption text-fg-subtle select-none"
      data-testid="fork-origin-divider"
    >
      <div className="h-px flex-1 bg-line" />
      {parentTitle === undefined ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Split size={12} className="shrink-0" />
          <span className="truncate">{label}</span>
        </span>
      ) : (
        <button
          type="button"
          className="inline-flex min-w-0 items-center gap-1 hover:text-fg-muted transition-colors"
          onClick={() => useChatStore.getState().switchThread(parentThreadId)}
        >
          <Split size={12} className="shrink-0" />
          <span className="truncate">{label}</span>
        </button>
      )}
      <div className="h-px flex-1 bg-line" />
    </div>
  );
}
