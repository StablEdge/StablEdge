import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpOAuthStatus, McpServerDetail } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { STATUS_NEEDS_AUTH, TRANSPORT_STDIO } from "./constants";
import { mcpApi, mcpCommandErrorText } from "./mcpApi";

/** 远程服务器且配置里声明了 `oauth` 时才显示登录区块。 */
export function showsOAuthSection(detail: McpServerDetail): boolean {
  const draft = detail.record.draft;
  return (draft.transport ?? TRANSPORT_STDIO) !== TRANSPORT_STDIO && !!draft.oauth;
}

/**
 * 详情·概览里的 OAuth 登录：未登录显示「登录」，已登录显示「重新授权」与「登出」。
 * 登录由宿主打开系统浏览器、在本机回调里拿授权码，令牌只进钥匙串，界面只拿到登录状态。
 */
export function McpOAuthSection({
  detail,
  onChanged,
}: {
  detail: McpServerDetail;
  onChanged: () => void;
}) {
  const { t } = useTranslation("skills");
  const id = detail.record.id;
  const [status, setStatus] = useState<McpOAuthStatus | null>(null);
  const [busy, setBusy] = useState<"login" | "logout" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await mcpApi.oauthStatus(id));
    } catch (e) {
      logger.error("[mcp] oauth status failed:", e);
      setError(mcpCommandErrorText(t, e));
    }
  }, [id, t]);

  useEffect(() => {
    void load();
  }, [load, detail.summary.status]);

  const run = async (kind: "login" | "logout", action: () => Promise<McpOAuthStatus>) => {
    setBusy(kind);
    setError(null);
    try {
      setStatus(await action());
      onChanged();
    } catch (e) {
      logger.error("[mcp] oauth action failed:", e);
      setError(mcpCommandErrorText(t, e));
      void load();
    } finally {
      setBusy(null);
    }
  };

  const signedIn = !!status?.signedIn;
  const needsAuth = !!status?.needsAuth || detail.summary.status === STATUS_NEEDS_AUTH;
  const stateKey = !signedIn ? "signedOut" : needsAuth ? "expired" : "signedIn";
  const tone = stateKey === "signedIn" ? "success" : "warning";

  return (
    <section className="space-y-2" data-testid="mcp-oauth-section">
      <h4 className="text-body font-medium text-fg">{t("mcp.oauth.title")}</h4>
      <InlineAlert
        tone={tone}
        actions={
          <span className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("login", () => mcpApi.oauthLogin(id))}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {busy === "login"
                ? t("mcp.oauth.waiting")
                : signedIn
                  ? t("mcp.oauth.reauthorize")
                  : t("mcp.oauth.login")}
            </button>
            {signedIn && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void run("logout", () => mcpApi.oauthLogout(id))}
                className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              >
                {t("mcp.oauth.logout")}
              </button>
            )}
          </span>
        }
      >
        <span data-testid="mcp-oauth-state">{t(`mcp.oauth.state.${stateKey}`)}</span>
        {signedIn && status?.scope && (
          <span className="ml-1 break-all text-fg-muted">
            {t("mcp.oauth.scope", { scope: status.scope })}
          </span>
        )}
      </InlineAlert>
      {busy === "login" && (
        <p className="text-micro text-fg-subtle">{t("mcp.oauth.waitingHint")}</p>
      )}
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
    </section>
  );
}
