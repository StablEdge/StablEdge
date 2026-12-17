import { useTranslation } from "react-i18next";
import type { McpTrustCard } from "../../../generated/commands";

/**
 * 确认卡的远程部分（§8.3）：完整 URL（不截断）、请求头名（不含值）、代理与内网开关。
 * 放在确认卡的 `<dl>` 网格里，所以只输出 dt / dd。
 */
export function McpTrustRemoteRows({ card }: { card: McpTrustCard }) {
  const { t } = useTranslation("skills");
  const onOff = (value: boolean) => (value ? t("mcp.trust.on") : t("mcp.trust.off"));
  return (
    <>
      <dt className="text-fg-muted">{t("mcp.trust.url")}</dt>
      <dd data-testid="mcp-trust-url" className="break-all font-mono text-fg-secondary">
        {card.url ?? ""}
      </dd>
      <dt className="text-fg-muted">{t("mcp.trust.headerNames")}</dt>
      <dd data-testid="mcp-trust-headers" className="break-all font-mono text-fg-secondary">
        {card.headerNames.length ? card.headerNames.join(", ") : t("mcp.none")}
      </dd>
      <dt className="text-fg-muted">{t("mcp.trust.noSystemProxy")}</dt>
      <dd className="text-fg">{onOff(card.noSystemProxy)}</dd>
      <dt className="text-fg-muted">{t("mcp.trust.allowPrivateNetwork")}</dt>
      <dd className={card.allowPrivateNetwork ? "text-danger" : "text-fg"}>
        {onOff(card.allowPrivateNetwork)}
      </dd>
    </>
  );
}
