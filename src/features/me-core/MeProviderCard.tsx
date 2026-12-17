import { useTranslation } from "react-i18next";
import { ME_RESOURCE_STATUS, type MeProvider } from "./meCoreTypes";
import { ME_DOT_TONE, MeStatusDot, type MeDotTone } from "./MeStatusDot";
import { ProviderLogo } from "./model-config/providerLogos";
import { isLoopbackUrl, loopbackPort } from "./model-config/meUrl";

/** 正常不标；只有真错误是红点，其余灰点（用户 12-13：不要五颜六色）。 */
export const ME_PROVIDER_STATUS_DOT: Readonly<Record<string, MeDotTone>> = {
  [ME_RESOURCE_STATUS.ERROR]: ME_DOT_TONE.ERROR,
  [ME_RESOURCE_STATUS.PENDING_TRUST]: ME_DOT_TONE.MUTED,
  [ME_RESOURCE_STATUS.DISABLED]: ME_DOT_TONE.MUTED,
};
const KNOWN_STATUS = new Set<string>(Object.values(ME_RESOURCE_STATUS));

/** 核心给的状态不认识时按出错处理。 */
export function providerStatusKey(provider: MeProvider): string {
  return KNOWN_STATUS.has(provider.status) ? provider.status : ME_RESOURCE_STATUS.ERROR;
}

/** 卡片上的地址：本机写「本机 · 端口」，其余只写主机名。 */
export function providerHostText(t: (key: string) => string, origin: string | null): string | null {
  if (!origin) return null;
  if (isLoopbackUrl(origin)) {
    const port = loopbackPort(origin);
    return port ? `${t("meCore.cfg.local")} · ${port}` : t("meCore.cfg.local");
  }
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/**
 * 服务商一行（用户 12-17 Q-614 甲）：图标、名字、模型数、状态，铺满宽度横排。
 * 域名和 Key 数点进详情再看；正常启用不写状态，停用灰点「已停用」，出问题才标。
 * 点整行进详情，所有操作都在详情里。不描边，靠底色分层（用户 12-13）。
 */
export function MeProviderCard({
  provider,
  name,
  logo,
  onOpen,
}: {
  provider: MeProvider;
  /** 按界面语言取好的显示名（{@link providerDisplayName}）。 */
  name: string;
  logo: string | null | undefined;
  onOpen: () => void;
}) {
  const { t } = useTranslation("settings");
  // 用户关掉的按「已停用」显示，不管核心报的其他状态。
  const statusKey = provider.enabled ? providerStatusKey(provider) : ME_RESOURCE_STATUS.DISABLED;
  const dot = ME_PROVIDER_STATUS_DOT[statusKey];
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`me-provider-card-${provider.id}`}
      className="group flex w-full min-w-0 items-center gap-3 rounded-xl bg-chat-inset px-4 py-2.5 text-left transition-colors hover:bg-surface-hover"
    >
      <ProviderLogo logo={logo} />
      {/* 名字不截断，放不下就换行（维护者 12-13）。 */}
      <span className="min-w-0 flex-1 break-words text-body font-medium text-fg">{name}</span>
      {/* 数量用复数键（P-026），俄语、阿拉伯语的几种复数形式也各有一条。 */}
      <span className="shrink-0 text-caption text-fg-subtle">
        {t("meCore.provider.modelCount", { count: provider.model_count })}
      </span>
      {dot ? (
        <span className="shrink-0">
          <MeStatusDot tone={dot}>{t(`meCore.provider.status.${statusKey}`)}</MeStatusDot>
        </span>
      ) : null}
    </button>
  );
}
