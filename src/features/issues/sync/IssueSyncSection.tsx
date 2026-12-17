/**
 * 设置页「任务同步」（41-4）：把本机任务镜像到 GitHub Issues / 飞书项目（团队版）。
 * 本机任务是真相源，外部只镜像状态、标签、评论、链接；外部的改动交给准入流程，不直接改本机。
 *
 * 每个平台一张卡片：连接状态、凭据（只进 Keyring）、绑定与校验、出站队列失败时的重试、断开。
 * GitHub 只认代码托管账号，这里不填令牌（`IssueSyncGithubCredential`），断开也只停用同步。
 * 当前版本不提供的平台（个人版的飞书项目）不显示。
 * 「只在应用运行时同步」对所有平台一样，页末只写一次，不再每张卡片底下重复（12-01）。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "../../../shared/ui/icons";
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { ConfirmModal } from "../../../components/Layout/projectFiles/ConfirmModal";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import { SettingsSection } from "../../settings/ui/SettingsRows";
import { SettingsDescMore } from "../../settings/ui/SettingsLearnMore";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_I18N_PREFIX as P, ISSUE_SYNC_PLATFORM } from "./constants";
import { IssueSyncBindingForm } from "./IssueSyncBindingForm";
import { IssueSyncCredentialForm } from "./IssueSyncCredentialForm";
import { IssueSyncGithubCredential } from "./IssueSyncGithubCredential";
import {
  canDisconnect,
  connectionOf,
  syncCodeKey,
  syncErrorKey,
  type IssueSyncConnection,
} from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";

const CONNECTION_TONE: Record<IssueSyncConnection, StatusTagTone> = {
  notConnected: "off",
  connected: "ok",
  syncing: "run",
  failing: "bad",
};

const LINK_BTN =
  "rounded-chat-control px-2 py-1 text-body text-brand transition-colors hover:bg-chat-hover hover:text-brand-hover disabled:opacity-50";
const DANGER_BTN =
  "rounded-md px-2 py-1 text-body text-fg-muted transition-colors hover:bg-danger-soft hover:text-danger";

function PlatformCard({
  info,
  onDisconnect,
}: {
  info: IssueSyncPlatformInfo;
  onDisconnect: () => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const connection = connectionOf(info);
  const [retrying, setRetrying] = useState(false);
  const bindingKey = `${info.platform}:${info.binding?.revision ?? 0}`;

  const retry = async () => {
    setRetrying(true);
    try {
      await useIssueSyncStore.getState().retry(info.platform);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div data-testid={`issue-sync-card-${info.platform}`} className="space-y-3 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-body font-medium text-fg">{t(`${P}.platform.${info.platform}`)}</div>
          <div className="text-caption text-fg-muted">
            {t(`${P}.platformDesc.${info.platform}`)}
          </div>
        </div>
        <StatusTag tone={CONNECTION_TONE[connection]}>
          {t(`${P}.connection.${connection}`)}
        </StatusTag>
      </div>
      {info.platform === ISSUE_SYNC_PLATFORM.GITHUB ? (
        <IssueSyncGithubCredential info={info} />
      ) : (
        <IssueSyncCredentialForm key={info.storedFields.join(",")} info={info} />
      )}
      {connection !== "notConnected" ? <IssueSyncBindingForm key={bindingKey} info={info} /> : null}
      {info.pendingOutbox > 0 ? (
        <div className="text-caption text-fg-muted">
          {t(`${P}.outbox.pending`, { count: info.pendingOutbox })}
        </div>
      ) : null}
      {info.failedOutbox > 0 || info.lastErrorCode ? (
        <InlineAlert tone="warning">
          <span className="flex flex-wrap items-center gap-2">
            {info.failedOutbox > 0 ? t(`${P}.outbox.failed`, { count: info.failedOutbox }) : null}
            {info.lastErrorCode ? t(syncCodeKey(info.lastErrorCode)) : null}
            {info.failedOutbox > 0 ? (
              <button
                type="button"
                data-testid={`issue-sync-retry-${info.platform}`}
                className={LINK_BTN}
                disabled={retrying}
                onClick={() => void retry()}
              >
                <RefreshCw size={12} className="mr-1 inline" />
                {t(`${P}.outbox.retry`)}
              </button>
            ) : null}
          </span>
        </InlineAlert>
      ) : null}
      {canDisconnect(info) ? (
        <div className="flex justify-end text-caption">
          <button
            type="button"
            data-testid={`issue-sync-disconnect-${info.platform}`}
            className={DANGER_BTN}
            onClick={onDisconnect}
          >
            {t(`${P}.disconnect.action`)}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function IssueSyncSection() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const platforms = useIssueSyncStore((s) => s.platforms);
  const loadError = useIssueSyncStore((s) => s.loadError);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const visible = platforms.filter((p) => p.available);

  useEffect(() => {
    void useIssueSyncStore.getState().refresh();
    const off = listenHostEvent(EVENT.HOST.ISSUE_SYNC_CHANGED, () => {
      void useIssueSyncStore.getState().refresh();
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);

  const confirmDisconnect = async () => {
    if (!disconnecting || busy) return;
    setBusy(true);
    try {
      await useIssueSyncStore.getState().disconnect(disconnecting);
    } finally {
      setBusy(false);
      setDisconnecting(null);
    }
  };

  return (
    // 页名已是「任务同步」，不挂同名小节标题（12-01）。
    <SettingsSection
      description={
        <SettingsDescMore
          text={t(`${P}.desc`)}
          title={t(`${P}.title`)}
          detail={t(`${P}.descDetail`)}
        />
      }
    >
      {loadError !== null && visible.length === 0 ? (
        <InlineAlert tone="danger">{t(syncErrorKey(loadError))}</InlineAlert>
      ) : null}
      {visible.map((info) => (
        <PlatformCard
          key={info.platform}
          info={info}
          onDisconnect={() => setDisconnecting(info.platform)}
        />
      ))}
      {visible.length > 0 ? (
        <p
          data-testid="issue-sync-running-only"
          className="px-4 py-2.5 text-caption text-fg-subtle"
        >
          {t(`${P}.runningOnly`)}
        </p>
      ) : null}
      {disconnecting ? (
        <ConfirmModal
          title={t(`${P}.disconnect.title`)}
          message={
            disconnecting === ISSUE_SYNC_PLATFORM.GITHUB
              ? t(`${P}.disconnect.messageGithub`)
              : t(`${P}.disconnect.message`, { platform: t(`${P}.platform.${disconnecting}`) })
          }
          confirmLabel={t(`${P}.disconnect.action`)}
          danger
          confirming={busy}
          onConfirm={() => void confirmDisconnect()}
          onCancel={() => {
            if (!busy) setDisconnecting(null);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
