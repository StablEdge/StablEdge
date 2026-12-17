/**
 * 设置页「代码托管账号」（§4.10.1）：已连接账号列表（账号名、主机、令牌掩码、权限）、删除。
 * 令牌只存 OS Keyring；这里只拿到非敏感元数据。`http://` 主机长期显示风险标记。
 * 添加账号（L8）不在页内填表，和总览一样打开连接向导，从选代码托管平台开始。
 * 登录过期的账号旁边给「重新登录」：打开连接向导，平台和服务器地址按这个账号带上。
 * 12-01：页名已是「代码托管账号」，不挂同名小节标题；令牌怎么存收进了解更多；
 * 「添加账号」一行只留标题和按钮，不再把向导步骤再说一遍。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, Trash2 } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import type { ConnectCapabilityKind, ForgeAccountInfo } from "../../../../generated/commands";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { openConnectWizard } from "../../../connect-hub/wizard/connectWizardStore";
import { useForgeStore } from "../../../git-actions/forgeStore";
import type { GitNotice } from "../../../git-actions/gitActionsNotice";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { ForgeCliCheckNote } from "./ForgeCliCheckNote";
import { ForgeUnsupportedNote } from "./ForgeUnsupportedNote";

/** 向导第一步只列代码托管平台（同状态栏的「连接账号」）。 */
const REPOSITORY_CAPABILITY: ConnectCapabilityKind = "repository";

export function ForgeAccountSection() {
  const { t } = useTranslation(["settings", "workspace"]);
  const accounts = useForgeStore((s) => s.accounts);
  const loaded = useForgeStore((s) => s.accountsLoaded);
  const loadError = useForgeStore((s) => s.accountsError);
  const [removing, setRemoving] = useState<ForgeAccountInfo | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<GitNotice | null>(null);

  useEffect(() => {
    void useForgeStore.getState().loadAccounts();
  }, []);

  const confirmRemove = async () => {
    if (!removing || removeBusy) return;
    setRemoveBusy(true);
    try {
      setRemoveError(await useForgeStore.getState().removeAccount(removing.key));
    } finally {
      setRemoveBusy(false);
      setRemoving(null);
    }
  };

  return (
    <SettingsSection
      description={
        <>
          {t("forge.desc")}
          <SettingsLearnMore title={t("forge.title")}>{t("forge.descDetail")}</SettingsLearnMore>
        </>
      }
    >
      {!loaded ? (
        <div className="flex items-center gap-2 px-4 py-3.5 text-caption text-fg-subtle">
          <RingSpinner size={14} /> {t("forge.loading")}
        </div>
      ) : loadError && accounts.length === 0 ? (
        <div
          data-testid="forge-accounts-error"
          className="flex items-center gap-2 px-4 py-3.5 text-caption text-danger"
        >
          <span className="min-w-0 flex-1 truncate" title={loadError.detail}>
            {t("forge.loadFailed")}
          </span>
          <button
            type="button"
            data-testid="forge-accounts-retry"
            onClick={() => void useForgeStore.getState().loadAccounts()}
            className="rounded-chat-control px-2 py-1 text-body text-brand transition-colors hover:bg-chat-hover hover:text-brand-hover"
          >
            {t("forge.retry")}
          </button>
        </div>
      ) : accounts.length === 0 ? (
        <div className="px-4 py-3.5 text-caption text-fg-subtle">{t("forge.empty")}</div>
      ) : (
        accounts.map((account) => (
          <div
            key={account.key}
            data-testid="forge-account-row"
            className="flex items-center justify-between gap-4 px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 truncate text-body font-medium text-fg">
                {account.login}
                {account.allowInsecureHttp ? (
                  <span
                    className="flex items-center gap-0.5 text-micro text-warning"
                    title={t("forge.insecureTitle")}
                  >
                    <ShieldAlert size={12} aria-hidden="true" />
                    {t("forge.insecure")}
                  </span>
                ) : null}
              </div>
              <div className="truncate text-caption text-fg-muted">
                {t(`forge.platform.${account.platform}`)} · {account.host} · {account.tokenMask}
                {account.origin && account.origin !== "manual"
                  ? ` · ${t(`forge.origin.${account.origin}`)}`
                  : null}
              </div>
              {account.reauthRequired ? (
                <div className="flex items-center gap-2 text-caption text-danger">
                  <span data-testid="forge-account-reauth" className="min-w-0 truncate">
                    {t("forge.reauthRequired")}
                  </span>
                  <button
                    type="button"
                    data-testid="forge-account-relogin"
                    onClick={() =>
                      openConnectWizard({ platform: account.platform, hostHint: account.host })
                    }
                    className="shrink-0 rounded text-brand underline-offset-2 hover:text-brand-hover hover:underline"
                  >
                    {t("forge.reauthAction")}
                  </button>
                </div>
              ) : null}
              <ForgeCliCheckNote issue={account.cliCheckIssue} />
              {account.missingScopes.length > 0 ? (
                <div className="truncate text-caption text-warning">
                  {t("forge.missingScopes", { scopes: account.missingScopes.join(", ") })}
                </div>
              ) : null}
              <ForgeUnsupportedNote platform={account.platform} />
            </div>
            <button
              type="button"
              title={t("forge.remove")}
              aria-label={t("forge.remove")}
              data-testid="forge-account-remove"
              onClick={() => setRemoving(account)}
              className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))
      )}

      {removeError ? (
        <div className="px-4 py-2 text-caption text-danger" title={removeError.detail}>
          {t(`workspace:${removeError.key}`, removeError.params)}
        </div>
      ) : null}

      <SettingsControlRow title={t("forge.add")}>
        <SettingsActionButton
          onClick={() => openConnectWizard({ capability: REPOSITORY_CAPABILITY })}
        >
          {t("forge.addAction")}
        </SettingsActionButton>
      </SettingsControlRow>

      {removing ? (
        <ConfirmModal
          title={t("forge.removeConfirm.title")}
          message={t("forge.removeConfirm.message", {
            login: removing.login,
            host: removing.host,
          })}
          confirmLabel={t("forge.remove")}
          danger
          confirming={removeBusy}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            if (!removeBusy) setRemoving(null);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
