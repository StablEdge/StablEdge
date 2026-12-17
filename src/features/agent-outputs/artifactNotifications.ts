import type { AgentOutputRow } from "../../generated/commands";
import { i18n } from "../../i18n";
import {
  DESKTOP_NOTIFY_KIND,
  sendBackgroundNotification,
  threadNotifyTarget,
} from "../../platform/notification";
import { noteTurnArtifact } from "../desktop-notification/turnSummaryNotifications";
import { NOTIFY_TOPIC } from "../os-notify/osNotifyConstants";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";

/** 产物到达时的流上下文：由流处理按对话此刻是否在跑提供（本模块不反向依赖 chatStore）。 */
export interface ArtifactPublishContext {
  threadRunning: boolean;
}

/**
 * 一件产物入库后：标题栏的未读角标，并计入本轮的合成系统通知。
 *
 * 0.4.5 起产物不再每件单独弹一条系统通知：一轮结束时「完成 + 产物数 + 待确认数」合成一条
 * （见 `desktop-notification/turnSummaryNotifications`），并且和完成通知一样**只在对话所在窗口
 * 不在前台时**弹出——用户正看着对话时，产物卡片、角标和小窗已经足够。
 *
 * 合成通知已发、晚到窗口已过且对话不在跑时才到的产物，退回单发（同样 background_only，按产物 id
 * 去重），不静默丢掉。
 *
 * 通知本身是 best-effort（未授权就静默不发），所以真正不会丢的那份记录是角标与产物面板：
 * 通知发不出去，用户回到窗口照样看得见。
 */
export function publishArtifactOutput(row: AgentOutputRow, context?: ArtifactPublishContext): void {
  const newlyNotified = useArtifactOutputStore.getState().upsert(row);
  if (!newlyNotified) return;
  // 同一件产物会被重复投递（重连重放、多次落库）：只在首次入库时计数。
  noteTurnArtifact(
    row.thread_id,
    row.id,
    context && {
      threadRunning: context.threadRunning,
      notifyAlone: () => notifyArtifactAlone(row),
    },
  );
}

function notifyArtifactAlone(row: AgentOutputRow): void {
  // 多窗口下每个窗口都可能处理到这件产物：按产物 id 去重，点击回到产物所属对话的窗口。
  sendBackgroundNotification(
    i18n.t("notification.title", { ns: "artifacts" }),
    i18n.t("notification.message", { ns: "artifacts", title: row.title || row.file_name }),
    row.thread_id ? threadNotifyTarget(row.thread_id) : undefined,
    { kind: DESKTOP_NOTIFY_KIND.INFO, dedupeKey: `artifact:${row.id}`, topic: NOTIFY_TOPIC.TASK },
  );
}
