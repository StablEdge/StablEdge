/**
 * 添加代码托管平台账号（个人令牌，§4.10.1）：选平台、填主机、粘贴令牌。
 * 提交后令牌直接交给宿主校验并写入 Keyring，前端立即清空输入框，不保留、不回显。
 * GitLab 的主机一栏叫「服务器地址」、不预填（Q-145，规则在 `forgeHostField.ts`）。
 */
import { useState } from "react";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useTranslation } from "react-i18next";
import type { ForgePlatform } from "../../../../generated/commands";
import { FIELD_TEXT_INPUT_CLASS } from "../../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { useForgeStore } from "../../../git-actions/forgeStore";
import type { GitNotice } from "../../../git-actions/gitActionsNotice";
import {
  FORGE_DEFAULT_PLATFORM,
  FORGE_PLATFORM_HOSTS,
  hostAfterPlatformChange,
  isServerAddressPlatform,
  prefilledHost,
} from "./forgeHostField";
import { ForgeQuickConnect } from "./ForgeQuickConnect";
import { ForgeUnsupportedNote } from "./ForgeUnsupportedNote";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";

/** 嵌在连接向导里用：平台已在向导第一步选定，导入和设备码登录由向导自己放。 */
export interface ForgeAccountFormEmbedding {
  platform: ForgePlatform;
  /** 预填的服务器地址；不给按平台默认（GitLab 留空让用户填）。 */
  host?: string;
  /** 给了才显示「取消」。 */
  onCancel?: () => void;
}

export function ForgeAccountForm({
  onDone,
  embedded,
}: {
  /** 账号已保存；没有嵌入时「取消」也走这里（收起表单）。 */
  onDone: () => void;
  embedded?: ForgeAccountFormEmbedding;
}) {
  const { t } = useTranslation(["settings", "workspace"]);
  const initialPlatform = embedded?.platform ?? FORGE_DEFAULT_PLATFORM;
  const [platform, setPlatform] = useState<ForgePlatform>(initialPlatform);
  const [host, setHost] = useState(() => embedded?.host ?? prefilledHost(initialPlatform));
  const onCancel = embedded ? embedded.onCancel : onDone;
  const [token, setToken] = useState("");
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<GitNotice | null>(null);
  const canSubmit = !saving && host.trim().length > 0 && token.trim().length > 0;

  const serverAddress = isServerAddressPlatform(platform);

  const choosePlatform = (value: ForgePlatform) => {
    setPlatform(value);
    setHost(hostAfterPlatformChange(platform, value, host));
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    const failure = await useForgeStore.getState().addAccount({
      platform,
      host: host.trim(),
      token: token.trim(),
      allowInsecureHttp,
    });
    setToken("");
    setSaving(false);
    if (failure) setError(failure);
    else onDone();
  };

  return (
    <div data-testid="forge-account-form" className={`space-y-2 ${embedded ? "" : "px-4 py-3"}`}>
      {/* 平台下拉单独一行，地址框占满下一行：自建实例地址常带端口和路径，不再被挤窄。 */}
      <div className="space-y-2">
        {embedded ? null : (
          <label className="block w-36 space-y-1">
            <span className="text-caption text-fg-subtle">{t("forge.form.platform")}</span>
            <select
              data-testid="forge-account-platform"
              value={platform}
              onChange={(e) => choosePlatform(e.target.value as ForgePlatform)}
              className={FIELD_TEXT_INPUT_CLASS}
            >
              {FORGE_PLATFORM_HOSTS.map((p) => (
                <option key={p.value} value={p.value}>
                  {t(`forge.platform.${p.value}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block min-w-0 space-y-1">
          <span className="text-caption text-fg-subtle">
            {t(serverAddress ? "forge.form.serverAddress" : "forge.form.host")}
          </span>
          <input
            data-testid="forge-account-host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder={t(
              serverAddress ? "forge.form.serverAddressPlaceholder" : "forge.form.hostPlaceholder",
            )}
            className={FIELD_TEXT_INPUT_CLASS}
          />
          {serverAddress ? (
            <span
              data-testid="forge-account-host-hint"
              className="block text-caption text-fg-subtle"
            >
              {t("forge.form.serverAddressHint")}
            </span>
          ) : null}
        </label>
      </div>
      <ForgeUnsupportedNote platform={platform} />
      <ForgeQuickConnect
        platform={platform}
        host={host}
        allowInsecureHttp={allowInsecureHttp}
        onConnected={onDone}
        inWizard={embedded !== undefined}
      />
      <label className="block space-y-1">
        <span className="text-caption text-fg-subtle">{t("forge.form.token")}</span>
        <input
          data-testid="forge-account-token"
          type="password"
          autoComplete="new-password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          className={FIELD_TEXT_INPUT_CLASS}
        />
        <span className="block text-caption text-fg-subtle">{t("forge.form.tokenHint")}</span>
      </label>
      <label className="flex items-center gap-2 text-caption text-fg-secondary">
        <input
          type="checkbox"
          data-testid="forge-account-insecure"
          checked={allowInsecureHttp}
          onChange={(e) => setAllowInsecureHttp(e.target.checked)}
        />
        {t("forge.form.allowInsecure")}
      </label>
      {error ? (
        <InlineAlert tone="danger">
          <span title={error.detail}>{t(`workspace:${error.key}`, error.params)}</span>
        </InlineAlert>
      ) : null}
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <button
            type="button"
            data-testid="forge-account-cancel"
            className={`${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`}
            onClick={onCancel}
          >
            {t("forge.form.cancel")}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="forge-account-submit"
          disabled={!canSubmit}
          onClick={() => void submit()}
          className={`${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`}
        >
          {saving ? <RingSpinner size={12} className="mr-1 inline" /> : null}
          {t("forge.form.submit")}
        </button>
      </div>
    </div>
  );
}
