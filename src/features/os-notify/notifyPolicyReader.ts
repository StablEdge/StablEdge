/**
 * 企业通知内容上限的读取方（系统通知方案 D5、宿主 R9）：启动时调一次 `notify_policy_get`，再订
 * `notify_policy_changed`（全窗口广播，值变了才发；换账号、停同步时清成 null 也发），填进
 * `useNotifyPolicyStore`，设置页据此锁住「通知里显示」。
 *
 * 宿主已经按「缺字段或 null 不限、认不得的按 none」解析过；这里再兜一次，认不得的按最严的 none。
 * 上限是 full 等于不限（和 UB、宿主口径一致），记成 null，设置页不锁。
 * 事件先于首次读取回来时，以事件为准，丢掉那次读取的结果。
 */
import type { NotifyPolicy } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useNotifyPolicyStore } from "./notifyPolicyStore";
import { NOTIFY_PREVIEW, NOTIFY_PREVIEW_ORDER, type NotifyPreviewLevel } from "./osNotifyConstants";

/** 宿主给的上限 → 前端档位；null 是不限（含 full）。 */
export function previewMaxOf(policy: NotifyPolicy | null | undefined): NotifyPreviewLevel | null {
  const raw: unknown = policy?.preview_max ?? null;
  if (raw === null || raw === NOTIFY_PREVIEW.FULL) return null;
  return NOTIFY_PREVIEW_ORDER.find((level) => level === raw) ?? NOTIFY_PREVIEW.NONE;
}

/** 读一次并订变化；返回取消函数。 */
export function watchNotifyPolicy(): () => void {
  let disposed = false;
  let changedByEvent = false;
  const apply = (policy: NotifyPolicy | null | undefined) =>
    useNotifyPolicyStore.getState().setPreviewMax(previewMaxOf(policy));

  const unlisten = listenHostEvent(EVENT.HOST.NOTIFY_POLICY_CHANGED, (event) => {
    if (disposed) return;
    changedByEvent = true;
    apply(event.payload);
  });

  invokeCmd(CMD.NOTIFY_POLICY_GET, {})
    .then((policy) => {
      if (!disposed && !changedByEvent) apply(policy);
    })
    .catch((error: unknown) => {
      // 旧宿主没有这条命令：按不限处理，设置页不锁。
      logger.warn("[os-notify] notify_policy_get failed", error);
    });

  return () => {
    disposed = true;
    void unlisten.then((off) => off()).catch(() => undefined);
  };
}
