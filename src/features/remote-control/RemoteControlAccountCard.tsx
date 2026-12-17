import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "../../shared/ui/icons";
import type { ConnectorAccountConfig } from "../../generated/commands";
import { useModelStore } from "../../stores/modelStore";
import {
  ACCOUNT_ACTION_KEYS,
  ACCOUNT_PROBLEM_KEYS,
  ACCOUNT_TAG_KEYS,
  primaryAction,
  type AccountAction,
  type AccountHealth,
} from "./accountHealth";
import { cardTagTone, connectionDotState, fixButtonClass, fixTextClass } from "./accountTone";
import { CardMoreMenu, type CardMenuItem } from "./CardMoreMenu";
import { CHANNEL_CATALOG, chatScopeView, directionKeys } from "./channelCatalog";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import { channelErrorHuman } from "./channelErrorHuman";
import { RemoteControlCardShell } from "./RemoteControlCardShell";
import { resolveRemotePermission, useRemotePermissionLabel } from "./remotePermission";
import { RC_META_STRONG_CLASS } from "./remoteControlStyles";

const META_ICON_SIZE = 13;
const BRAND_ICON_SIZE = 18;

/** 「⋯」菜单里另外几件事：打开详情、测试连接、停用、复制诊断、删除。 */
export type CardCommand = "open" | "test" | "disable" | "diag" | "delete";
export type CardIntent = AccountAction | CardCommand;

/**
 * 一个远端控制账号一张卡（UI 稿 11-06）。
 *
 * 一种状态一句话、一个按钮：登录失效 → 重新扫码 / 更新凭据，连不上 → 立即重试，
 * 没选模型 → 选模型，有新会话（先问我）→ 去放行，停用 → 启用。失效、连不上时那句话是红字、
 * 按钮是主色；错误码只进诊断，界面上只说人话。没事的时候不出底部操作区。
 * 「⋯」菜单所有渠道都有，修复按钮已经在卡面上的那一项不再在菜单里重复。
 */
export type RemoteControlAccountCardProps = {
  account: ConnectorAccountConfig;
  health: AccountHealth;
  busy?: boolean;
  onOpen: () => void;
  onAction: (action: CardIntent) => void;
  onRetry?: () => void;
};

export function RemoteControlAccountCard({
  account,
  health,
  busy = false,
  onOpen,
  onAction,
  onRetry,
}: RemoteControlAccountCardProps) {
  const { t } = useTranslation("kb");
  const permissionLabel = useRemotePermissionLabel();
  const entry = CHANNEL_CATALOG.find((item) => item.provider === account.provider);
  const kind = entry?.kind ?? "webhook";
  const scope = chatScopeView(entry);
  const webhook = entry?.direction === "sendOnly";
  const sessionCount = account.outbound_peer_allowlist?.length ?? 0;
  const permission = resolveRemotePermission(account.permission);
  const models = useModelStore((state) => state.models);
  const modelName = (key: string) => models.find((model) => model.key === key)?.displayName ?? key;
  const action = primaryAction(health);
  const reauth: AccountAction = entry?.qrLogin ? "rescan" : "credential";
  const disabled = account.enabled === false;
  const dim = health.tag === "paused" || health.tag === "disabled";
  const dotState = connectionDotState(health);

  const menuItems: CardMenuItem[] = [
    { key: "open", label: t("channel.card.openDetail"), onSelect: () => onAction("open") },
    {
      key: "test",
      label: t(webhook ? "channel.test.sendWebhook" : "channel.test.run"),
      onSelect: () => onAction("test"),
    },
    ...(action === reauth
      ? []
      : [{ key: reauth, label: t(ACCOUNT_ACTION_KEYS[reauth]), onSelect: () => onAction(reauth) }]),
    {
      key: "toggle",
      label: t(disabled ? "channel.statusBar.enable" : "channel.card.disable"),
      onSelect: () => onAction(disabled ? "enable" : "disable"),
    },
    { key: "diag", label: t("channel.access.copyDiagnostics"), onSelect: () => onAction("diag") },
    {
      key: "delete",
      label: t("channel.card.delete"),
      danger: true,
      onSelect: () => onAction("delete"),
    },
  ];

  const direction = entry ? t(directionKeys(entry).label) : null;
  // 宿主还没有显示名字段（M7），标题先用渠道名；原始 ID 单独一段，方便认出是哪一个机器人。
  const subtitle = (
    <>
      <span>{account.account_id}</span>
      {[direction, t(scope.labelKey)].filter(Boolean).map((part) => ` · ${part}`)}
    </>
  );

  return (
    <RemoteControlCardShell
      title={t(`channel.providerName.${account.provider}`)}
      subtitle={subtitle}
      icon={<ChannelBrandIcon kind={kind} size={BRAND_ICON_SIZE} />}
      dot={dotState && { state: dotState }}
      dim={dim}
      status={
        health.tag && {
          tone: cardTagTone(health.tag),
          label: t(ACCOUNT_TAG_KEYS[health.tag]),
        }
      }
      menu={<CardMoreMenu label={t("channel.remoteControl.cardMore")} items={menuItems} />}
      meta={[
        // 权限档要在卡面上看得见：「完全操作」等同本人坐在电脑前，主文字色加盾牌（不用红，红只给故障）。
        permission === "full" ? (
          <span key="perm" className={RC_META_STRONG_CLASS} data-permission="full">
            <ShieldCheck size={META_ICON_SIZE} />
            {permissionLabel(permission)}
          </span>
        ) : (
          <span key="perm">{permissionLabel(permission)}</span>
        ),
        account.model_key ? (
          <span key="model">{modelName(account.model_key)}</span>
        ) : (
          <span key="model" className="text-fg-secondary">
            {t("channel.card.noModel")}
          </span>
        ),
        <span key="sessions">
          {t(webhook ? "channel.card.targetCount" : "channel.remoteControl.sessionCount", {
            count: sessionCount,
          })}
        </span>,
        account.allow_send_files && <span key="files">{t("channel.card.sendFiles")}</span>,
      ]}
      fix={
        action ? (
          <AccountFix
            health={health}
            action={action}
            qrLogin={entry?.qrLogin ?? false}
            busy={busy}
            onAction={onAction}
            onRetry={onRetry}
          />
        ) : undefined
      }
      onClick={onOpen}
    />
  );
}

/** 断开（缺凭据、失效、连不上）：红字 + 主色按钮；其余（未配完、待放行、启用）：灰字 + 次按钮。 */
function AccountFix({
  health,
  action,
  qrLogin,
  busy,
  onAction,
  onRetry,
}: {
  health: AccountHealth;
  action: AccountAction;
  qrLogin: boolean;
  busy: boolean;
  onAction: (action: CardIntent) => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation("kb");
  const text = fixText(health, action, qrLogin, t);
  // 卡片本身点开详情；按钮只做自己的事。
  const click = (event: MouseEvent) => {
    event.stopPropagation();
    if (action === "retry") onRetry?.();
    else onAction(action);
  };
  return (
    <>
      <span className={`min-w-0 flex-1 truncate text-caption ${fixTextClass(health)}`} title={text}>
        {text}
      </span>
      <button
        type="button"
        disabled={action === "retry" && (busy || !onRetry)}
        onClick={click}
        className={fixButtonClass(health)}
      >
        {t(ACCOUNT_ACTION_KEYS[action])}
      </button>
    </>
  );
}

function fixText(
  health: AccountHealth,
  action: AccountAction,
  qrLogin: boolean,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (action === "enable") return t("channel.card.disabledHint");
  if (action === "approve") return t("channel.issues.pending", { count: health.pending });
  if (health.problem === "expired") {
    return t(qrLogin ? "channel.card.expiredQr" : "channel.card.expiredCredential");
  }
  if (health.problem === "modelMissing") return t("channel.card.modelMissing");
  if (health.problem && health.problem !== "unreachable") {
    return t(ACCOUNT_PROBLEM_KEYS[health.problem]);
  }
  return channelErrorHuman(health.code, t as never);
}
