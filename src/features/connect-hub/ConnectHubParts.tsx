/**
 * 总览页里反复出现的小块：平台图标、一行能力状态、一个行内按钮。
 *
 * 能力按状态归组，一种状态一行：「可用：仓库与合并请求、CI」「暂不支持：任务同步」。
 * 状态用文字标签，不只靠颜色。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { GitPullRequest, ListChecks } from "../../shared/ui/icons";
import type {
  ConnectCapability,
  ConnectCapabilityState,
  ConnectCategory,
  ConnectPlatformId,
} from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import { ChannelBrandIcon } from "../remote-control/ChannelBrandIcon";
import {
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_LINK_BUTTON_CLASS,
} from "../settings/ui/settingsStyles";
import { capabilityGroups, capabilityTone, channelKindOf } from "./connectHubModel";
import { useHubList } from "./useHubList";

const PLATFORM_ICON_SIZE = 16;

/** 平台图标：IM 用渠道自己的品牌图标，代码托管和任务平台按分组用一个通用图标。 */
export function HubPlatformIcon({
  platform,
  category,
}: {
  platform: ConnectPlatformId;
  category: ConnectCategory;
}) {
  if (category === "forge") return <GitPullRequest size={PLATFORM_ICON_SIZE} aria-hidden="true" />;
  if (category === "tracker") return <ListChecks size={PLATFORM_ICON_SIZE} aria-hidden="true" />;
  const kind = channelKindOf(platform);
  return kind ? <ChannelBrandIcon kind={kind} size={PLATFORM_ICON_SIZE} /> : null;
}

/** 有补充说明（悬停提示）的状态。 */
const STATE_HINT_KEYS: Partial<Record<ConnectCapabilityState, string>> = {
  unverified: "connectHub.stateHint.unverified",
  missing_scope: "connectHub.stateHint.missing_scope",
  needs_reauth: "connectHub.stateHint.needs_reauth",
  not_configured: "connectHub.stateHint.not_configured",
};

/** 一行：状态标签 + 这一状态下的内容。 */
export function HubStateLine({
  state,
  children,
}: {
  state: ConnectCapabilityState;
  children: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const hint = STATE_HINT_KEYS[state];
  return (
    <div
      data-testid="connect-hub-capability-line"
      data-state={state}
      className="flex items-center gap-2 text-caption text-fg-muted"
    >
      <StatusTag tone={capabilityTone(state)} title={hint ? t(hint) : undefined}>
        {t(`connectHub.state.${state}`)}
      </StatusTag>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/** 一个身份的全部能力，按状态归组。 */
export function HubCapabilityLines({
  capabilities,
}: {
  capabilities: readonly ConnectCapability[];
}) {
  const { t } = useTranslation("settings");
  const list = useHubList();
  return (
    <>
      {capabilityGroups(capabilities).map((group) => (
        <HubStateLine key={group.state} state={group.state}>
          {list(group.kinds.map((kind) => t(`connectHub.capability.${kind}`)))}
        </HubStateLine>
      ))}
    </>
  );
}

/** 行内按钮：`link` 是文字链接档（跳去别的页），默认是次按钮。 */
export function HubButton({
  children,
  onClick,
  disabled,
  link,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  link?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className={
        link ? `${SETTINGS_LINK_BUTTON_CLASS} shrink-0` : SETTINGS_INLINE_ACTION_BUTTON_CLASS
      }
    >
      {children}
    </button>
  );
}
