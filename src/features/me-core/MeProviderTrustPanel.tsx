import { useTranslation } from "react-i18next";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../settings/ui/settingsStyles";
import { trustOrigins } from "./meCoreApi";
import type { MeProvider } from "./meCoreTypes";
import { trustProviderOrigin } from "./meProviderSetup";
import { blockedOrigins, providerTrustFallback } from "./meProviderStatus";

type Run = (task: () => Promise<string | null>) => Promise<void>;

/**
 * 「地址未确认」时的确认入口（对齐稿 v0.2 §2.12 D10）：核心列出被拦的 Key 和地址就逐条信任；
 * 没列出时按供应商的生效地址整组确认，连地址都没有就只提示去检查配置。确认接口幂等，失败了再点一次即可。
 */
export function MeProviderTrustPanel({
  provider,
  busy,
  run,
}: {
  provider: MeProvider;
  busy: boolean;
  run: Run;
}) {
  const { t } = useTranslation("settings");
  const blocked = blockedOrigins(provider);
  const fallback = providerTrustFallback(provider);
  if (!blocked.length && !fallback) return null;

  const rows = blocked.length
    ? blocked.map((item) => ({
        id: `${item.key_ref}|${item.origin}`,
        origin: item.origin as string,
        trust: () => trustOrigins(item.key_ref, [item.origin as string]),
      }))
    : fallback?.origin
      ? [
          {
            id: fallback.origin,
            origin: fallback.origin,
            trust: () => trustProviderOrigin(provider.id, fallback.origin as string),
          },
        ]
      : [];

  return (
    <div
      className="space-y-1 rounded-md bg-chat-inset px-3 py-2 text-caption"
      data-testid={`me-provider-trust-${provider.id}`}
    >
      <div className="text-fg-secondary">
        {t(rows.length ? "meCore.provider.trustTitle" : "meCore.provider.trustNoOrigin")}
      </div>
      {rows.map((row) => (
        <div key={row.id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono">{row.origin}</span>
          <button
            type="button"
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            disabled={busy}
            onClick={() => void run(async () => (await row.trust(), null))}
          >
            {t("meCore.provider.trust")}
          </button>
        </div>
      ))}
    </div>
  );
}
