import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { openExternal } from "../../../platform/shell";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { SecretInput } from "../../../shared/ui/SecretInput";
import { ME_DOT_TONE, MeStatusDot } from "../MeStatusDot";
import { ME_FIELD, ME_HINT, ME_INPUT, ME_LABEL, ME_LINK, ME_MONO } from "./meConfigStyles";
import { discoveryErrorText } from "./meDiscoveryText";
import { ME_DISCOVERY_ERROR, type MePreset } from "./mePresetTypes";
import { isLoopbackUrl } from "./meUrl";
import type { MeDiscoveryView } from "./useDraftDiscovery";

/**
 * 首次接入第一步「连接」（api-first 稿）：接入方式（多端点时）、API Key、服务地址。
 * 地址默认只读，点「修改」才变成输入框；必须自填地址的直接是输入框。
 * Key 明确无效时红点写在 Key 下面，其他失败（网络、没有目录接口）和信任确认写在地址下面。
 */
export function MeConnectStep({
  preset,
  connectionId,
  onPickConnection,
  baseUrl,
  onBaseUrl,
  urlRequired,
  editingUrl,
  onToggleEditUrl,
  secret,
  onSecret,
  view,
  changed,
  onSubmit,
}: {
  preset: MePreset;
  connectionId: string;
  onPickConnection: (id: string) => void;
  baseUrl: string;
  onBaseUrl: (value: string) => void;
  urlRequired: boolean;
  editingUrl: boolean;
  onToggleEditUrl: () => void;
  secret: string;
  onSecret: (value: string) => void;
  view: MeDiscoveryView;
  /** 拿到列表后又改了地址或 Key：列表和勾选已清掉，提示重新获取、核对手输的 ID。 */
  changed: boolean;
  onSubmit: () => void;
}) {
  const { t } = useTranslation("settings");
  const keyRequired = preset.key.required;
  const authFailed = view.phase === "failed" && view.error.code === ME_DISCOVERY_ERROR.AUTH_FAILED;
  const enter = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onSubmit();
    }
  };

  return (
    <>
      {preset.connections.length > 1 ? (
        <div className="flex gap-1 self-start rounded-lg bg-chat-inset p-1" role="tablist">
          {preset.connections.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === connectionId}
              className={`h-7 rounded-md px-3 text-body ${item.id === connectionId ? "bg-surface-elevated font-medium text-fg shadow-sm" : "text-fg-muted hover:text-fg"}`}
              onClick={() => onPickConnection(item.id)}
            >
              {item.label ?? item.id}
            </button>
          ))}
        </div>
      ) : null}

      <div className={ME_FIELD}>
        <div className={ME_LABEL}>
          <label htmlFor="me-connect-key">{t("meCore.form.key")}</label>
          {!keyRequired ? (
            <span className="text-caption font-normal text-fg-subtle">
              {t("meCore.cfg.key.optional")}
            </span>
          ) : null}
          {preset.key.get_url ? (
            <button
              type="button"
              className={`ml-auto ${ME_LINK} text-caption`}
              onClick={() => void openExternal(preset.key.get_url as string)}
            >
              {t("meCore.cfg.key.get")} ↗
            </button>
          ) : null}
        </div>
        <SecretInput
          id="me-connect-key"
          className={ME_INPUT}
          autoComplete="off"
          autoFocus={keyRequired}
          placeholder={t(keyRequired ? "meCore.form.keyHint" : "meCore.cfg.key.optionalHint")}
          value={secret}
          onChange={(event) => onSecret(event.target.value)}
          onKeyDown={enter}
          data-testid="me-preset-key"
        />
        {authFailed ? (
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
            {discoveryErrorText(t, view.error)}
          </MeStatusDot>
        ) : null}
      </div>

      <div className={ME_FIELD}>
        <div className={ME_LABEL}>
          <span>{t("meCore.cfg.baseUrl")}</span>
          {!urlRequired ? (
            <button
              type="button"
              className={`ml-auto ${ME_LINK} text-caption`}
              onClick={onToggleEditUrl}
              data-testid="me-connect-edit-url"
            >
              {t(editingUrl ? "meCore.cfg.connect.cancelEdit" : "meCore.cfg.connect.edit")}
            </button>
          ) : null}
        </div>
        {editingUrl || urlRequired ? (
          <input
            className={`${ME_INPUT} ${ME_MONO}`}
            aria-label={t("meCore.cfg.baseUrl")}
            value={baseUrl}
            autoFocus={editingUrl}
            placeholder={urlRequired ? t("meCore.cfg.baseUrlRequired") : ""}
            onChange={(event) => onBaseUrl(event.target.value)}
            onKeyDown={enter}
            data-testid="me-connect-url"
          />
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-body text-fg">
            <span className="min-w-0 break-all">{baseUrl}</span>
            {isLoopbackUrl(baseUrl) ? (
              <span className="shrink-0 text-caption text-fg-subtle">{t("meCore.cfg.local")}</span>
            ) : null}
          </div>
        )}
      </div>

      <div role="status" className="empty:hidden">
        {view.phase === "loading" ? (
          <span className={`flex items-center gap-2 ${ME_HINT}`}>
            <RingSpinner size={14} />
            {t("meCore.cfg.model.loading")}
          </span>
        ) : view.phase === "trust" ? (
          <p className="text-body text-fg-secondary">
            {t("meCore.cfg.trust.line", { origin: view.origin })}
          </p>
        ) : view.phase === "failed" && !authFailed ? (
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
            {discoveryErrorText(t, view.error)}
          </MeStatusDot>
        ) : changed ? (
          <p className={ME_HINT}>{t("meCore.cfg.connect.changed")}</p>
        ) : null}
      </div>
    </>
  );
}
