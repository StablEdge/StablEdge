/**
 * 侧栏「远端控制」那一行的红点（unslop 稿 11-07，Q392）：有渠道断开（缺凭据、登录失效、
 * 连不上）时亮一颗 danger 连接点，和卡片图标角上那颗是同一个组件；没配完、待放行不亮。
 * 展开在行尾，收起时和「待办任务」角标一样挂在图标右上角（DOT 档，点比数字小）。
 * 只读全局状态 store，不自己取数（取数在 `useRemoteControlStatusSync`）。
 */
import { useTranslation } from "react-i18next";
import { UNREAD_BADGE_PLACEMENT } from "../../shared/ui/unreadBadgeConstants";
import { healthOf } from "./accountHealth";
import { isBrokenHealth } from "./accountTone";
import { ConnectionDot } from "./ConnectionDot";
import {
  remoteControlHealthContext,
  useRemoteControlStatusStore,
} from "./remoteControlStatusStore";

/** 与 `sidebarNavItems.ts` 里一级导航的 id 一致。 */
export const REMOTE_CONTROL_NAV_ID = "remote-control";

export interface RemoteControlNavBadgeProps {
  navId: string;
  expanded: boolean;
}

export function RemoteControlNavBadge({ navId, expanded }: RemoteControlNavBadgeProps) {
  const { t } = useTranslation("kb");
  const broken = useRemoteControlStatusStore((state) => {
    const context = remoteControlHealthContext(state);
    return context
      ? (context.config.accounts ?? []).some((account) =>
          isBrokenHealth(healthOf(account, context)),
        )
      : false;
  });
  if (navId !== REMOTE_CONTROL_NAV_ID || !broken) return null;
  return (
    <ConnectionDot
      state="broken"
      label={t("channel.nav.broken")}
      className={expanded ? UNREAD_BADGE_PLACEMENT.INLINE : UNREAD_BADGE_PLACEMENT.DOT}
    />
  );
}
