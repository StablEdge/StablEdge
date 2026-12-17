import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { LoadingOutlined } from "@ant-design/icons";
import { GitBranch } from "../../shared/ui/icons";

/** 对话标签图标的尺寸（与主对话的网络图标、介入卡片图标一致）。 */
export const CONVERSATION_TAB_ICON_SIZE = 13;

const CORNER_DOT_CLASS = "absolute -right-1 -top-1 h-2 w-2 rounded-full ring-1 ring-surface";

/**
 * 普通对话标签的图标位。优先级：运行中（整个换成转圈）> 意外中断（右上角红点）> 未读（右上角蓝点）；
 * 需要用户处理时调用方换成 `InterventionTabIcon`，不走这里。工作树角标与上述状态叠加。
 */
export function ConversationTabIcon({
  icon: Icon,
  running,
  unread,
  interrupted = false,
  worktree,
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
  running: boolean;
  unread: boolean;
  /** 上一轮意外中断、用户还没打开看。 */
  interrupted?: boolean;
  /** 在独立工作树里的对话：分支名，角标提示。 */
  worktree?: string;
}) {
  const { t } = useTranslation("chat");
  if (running) {
    return <LoadingOutlined className="shrink-0 text-fg-muted text-caption" />;
  }
  const interruptedLabel = interrupted ? t("tabs.interrupted") : undefined;

  return (
    <span
      className="relative inline-flex shrink-0"
      title={[interruptedLabel, worktree].filter(Boolean).join("\n") || undefined}
    >
      <Icon size={CONVERSATION_TAB_ICON_SIZE} className="text-fg-muted" />
      {interrupted ? (
        <span
          role="img"
          aria-label={interruptedLabel}
          data-testid="conversation-tab-interrupted"
          className={`${CORNER_DOT_CLASS} bg-danger`}
        />
      ) : unread ? (
        <span
          data-testid="conversation-tab-unread"
          className={`${CORNER_DOT_CLASS} bg-brand-500`}
          aria-hidden="true"
        />
      ) : null}
      {worktree ? (
        <GitBranch
          size={8}
          data-testid="conversation-tab-worktree"
          className="absolute -bottom-1 -right-1 rounded-sm bg-surface text-success"
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}
