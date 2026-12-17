import { useTranslation } from "react-i18next";
import { useRemoteTurnStore } from "../../features/remote-control/remoteTurnStore";
import {
  INTERVENTION_TITLE_KEYS,
  interventionKey,
  parseInterventionKey,
  pendingInterventionOf,
} from "../../features/chat/intervention/pendingIntervention";
import { useUntimedSettingsKey } from "../../features/chat/decision-card/approvalOverdue";
import { useChatStore } from "../../stores/chatStore";
import type { ActivityIndicatorProps } from "../../shared/ui/ActivityIndicator";

export type ThreadActivity = Omit<ActivityIndicatorProps, "className"> & {
  /** 状态位有内容（决定行尾位是否自己顶到右侧）。 */
  visible: boolean;
};

const NO_EXTRA_IDS: readonly string[] = [];

/**
 * 侧栏对话行的状态位：需要处理 / 运行中 / 意外中断 / 未读，以及各自的提示文案。
 * `extraIds`：fork 分组收起时把子对话的状态一并汇总到父行上，各状态取「任一条成立」，
 * 再由 ActivityIndicator 按优先级只画最高的那个。
 */
export function useThreadActivity(
  threadId: string,
  extraIds: readonly string[] = NO_EXTRA_IDS,
): ThreadActivity {
  const { t } = useTranslation("workspace");
  const { t: tc } = useTranslation("chat");
  const ids = extraIds.length > 0 ? [threadId, ...extraIds] : [threadId];
  // 关掉标签页并不会终止这一轮（终止只能靠停止键）。不在列表里标出来的话，一条还在
  // 跑的对话看起来和闲着的完全一样，用户只会以为它卡住了或者早就结束了。
  const isRunning = useChatStore((s) => ids.some((id) => Boolean(s.streamingByThread[id])));
  const isRemoteRunning = useRemoteTurnStore((s) => ids.some((id) => Boolean(s.busyThreads[id])));
  // 限时设置读到或变了就重渲：下面的选择器随之重判确认卡是否已过截止时间。
  useUntimedSettingsKey();
  // 序列化成字符串比较：流式 token 每次都换 segments 引用，不能让整行跟着重渲。
  const attentionKey = useChatStore((s) => {
    for (const id of ids) {
      const key = interventionKey(pendingInterventionOf(s.segmentsByThread[id]));
      if (key) return key;
    }
    return "";
  });
  const unread = useChatStore((s) => ids.some((id) => s.completedUnreadThreadIds.includes(id)));
  const interrupted = useChatStore((s) =>
    ids.some((id) => (s.interruptedThreadIds ?? []).includes(id)),
  );
  const intervention = parseInterventionKey(attentionKey);
  const running = isRunning || isRemoteRunning;
  const attention = intervention !== null;
  return {
    running,
    unread,
    attention,
    interrupted,
    runningLabel: t("thread.running"),
    attentionLabel: intervention ? tc(INTERVENTION_TITLE_KEYS[intervention.kind]) : undefined,
    interruptedLabel: tc("tabs.interrupted"),
    visible: running || unread || attention || interrupted,
  };
}
