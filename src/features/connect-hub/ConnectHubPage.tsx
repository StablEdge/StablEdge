/**
 * 设置 › 连接与账号 › 总览：所有外部平台放在一页看——连了谁、每项能力能不能用、各用途用的是谁。
 *
 * 三段：代码托管、任务与项目、IM 与远端控制。这一页只读加跳转，改动仍在各自的页面做；
 * 例外是添加账号（连接向导，挂在主窗口）。企业开了内容合规检测时，顶部多一节「企业合规检测：已开启」（Q-314）。
 * IM 渠道账号与状态取自远端控制的状态仓库，页面打开期间按远端控制页的节奏刷新。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "../../shared/ui/icons";
import type { ConnectCategory, ConnectorAccountConfig } from "../../generated/commands";
import { RingSpinner } from "../../shared/ui/RingSpinner";
import {
  refreshRemoteControlStatus,
  remoteControlHealthContext,
  useRemoteControlStatusStore,
} from "../remote-control/remoteControlStatusStore";
import { TEAM_MESSAGES } from "../../flavor/teamMessages";
import { useRemoteControlPagePresence } from "../remote-control/useRemoteControlStatusSync";
import { SettingsSection, SettingsTabLayout } from "../settings/ui/SettingsRows";
import { HUB_CATEGORIES, HUB_I18N_NAMESPACES } from "./connectHubModel";
import { HubButton } from "./ConnectHubParts";
import { ConnectHubPlatformCard } from "./ConnectHubPlatformCard";
import { useConnectHubOverview } from "./useConnectHubOverview";

const { ContentAuditSettingsSection } = TEAM_MESSAGES;

const NO_ACCOUNTS: readonly ConnectorAccountConfig[] = [];

export function ConnectHubPage() {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const { overview, failed, reload } = useConnectHubOverview();
  useRemoteControlPagePresence();

  const config = useRemoteControlStatusStore((state) => state.config);
  const secretPresence = useRemoteControlStatusStore((state) => state.secretPresence);
  const accountCodes = useRemoteControlStatusStore((state) => state.accountCodes);
  const pending = useRemoteControlStatusStore((state) => state.pending);
  const connector = useRemoteControlStatusStore((state) => state.connector);
  const healthContext = useMemo(
    () => remoteControlHealthContext({ config, secretPresence, accountCodes, pending, connector }),
    [config, secretPresence, accountCodes, pending, connector],
  );
  const accounts = config?.accounts ?? NO_ACCOUNTS;

  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    refreshRemoteControlStatus();
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  };

  const platformsOf = (category: ConnectCategory) =>
    (overview?.platforms ?? []).filter((view) => view.category === category);

  return (
    <SettingsTabLayout>
      <div className="flex items-center justify-end gap-4 px-1">
        <HubButton
          testId="connect-hub-refresh"
          disabled={refreshing || overview === null}
          onClick={() => void refresh()}
        >
          {refreshing ? <RingSpinner size={12} /> : <RefreshCw size={12} aria-hidden="true" />}
          {t("connectHub.refresh")}
        </HubButton>
      </div>

      <ContentAuditSettingsSection />

      {overview === null ? (
        <SettingsSection>
          {failed ? (
            <div
              data-testid="connect-hub-error"
              role="alert"
              className="flex items-center gap-2 px-4 py-3.5 text-caption text-danger"
            >
              <span className="min-w-0 flex-1">{t("connectHub.loadFailed")}</span>
              <HubButton testId="connect-hub-retry" onClick={() => void reload()}>
                {t("connectHub.retry")}
              </HubButton>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-4 py-3.5 text-caption text-fg-subtle">
              <RingSpinner size={14} /> {t("connectHub.loading")}
            </div>
          )}
        </SettingsSection>
      ) : (
        HUB_CATEGORIES.map((category) => {
          const platforms = platformsOf(category);
          if (platforms.length === 0) return null;
          return (
            <SettingsSection
              key={category}
              title={t(`connectHub.category.${category}`)}
              description={t(`connectHub.categoryDesc.${category}`)}
            >
              {platforms.map((view) => (
                <ConnectHubPlatformCard
                  key={view.platform}
                  view={view}
                  accounts={accounts}
                  healthContext={healthContext}
                  onChanged={reload}
                />
              ))}
            </SettingsSection>
          );
        })
      )}
    </SettingsTabLayout>
  );
}
