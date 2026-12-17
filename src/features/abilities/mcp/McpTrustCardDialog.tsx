import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ShieldCheck } from "../../../shared/ui/icons";
import type { McpServerDetail, McpTrustCard } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { useYieldPluginWindowTopmost } from "../../../shared/hooks/useYieldPluginWindowTopmost";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import {
  DANGER_KINDS,
  MCP_ICON_SIZE,
  TRANSPORT_STDIO,
  TRUST_WARNING_FALLBACK_KEY,
  TRUST_WARNING_KEYS,
} from "./constants";
import { mcpApi, mcpErrorText } from "./mcpApi";
import { McpTrustRemoteRows } from "./McpTrustRemoteRows";
import { trustAndEnable } from "./mcpTrust";

const KNOWN_DANGERS: ReadonlySet<string> = new Set(DANGER_KINDS);
const MONO_BLOCK_CLASS =
  "max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface px-3 py-2 font-mono text-caption text-fg-secondary";

/**
 * 首次启用确认卡（§10.2）：完整命令与参数（不截断，可滚动）、工作目录、环境变量名、
 * 远程 URL、档位、固定警示文案与危险模式高亮。只有「启用」/「取消」，没有「全部启用」。
 *
 * 「启用」= 按卡片上的指纹信任 + 打开开关；配置在此期间被改过，宿主按指纹不符拒绝。
 */
export function McpTrustCardDialog({
  serverId,
  onClose,
  onEnabled,
}: {
  serverId: string;
  onClose: () => void;
  onEnabled: () => void;
}) {
  const { t } = useTranslation("skills");
  const [detail, setDetail] = useState<McpServerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useYieldPluginWindowTopmost();

  useEffect(() => {
    let cancelled = false;
    mcpApi
      .getServer(serverId)
      .then((value) => !cancelled && setDetail(value))
      .catch((e: unknown) => !cancelled && setError(mcpErrorText(e)));
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  const card = detail?.trustCard;
  const blocked = !card || card.problems.length > 0;

  const enable = async () => {
    if (!detail || !card) return;
    setBusy(true);
    setError(null);
    try {
      await trustAndEnable(detail);
      onEnabled();
    } catch (e) {
      logger.error("[mcp] trust server failed:", e);
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal onClose={onClose} variant="form">
      <AppModalHeader
        title={t("mcp.trust.title", { name: detail?.summary.name ?? "" })}
        description={t("mcp.trust.description")}
        icon={<ShieldCheck size={MCP_ICON_SIZE} />}
        showClose
        closeLabel={t("mcp.action.cancel")}
      />
      <AppModalBody className="space-y-3">
        {card && <TrustCardBody card={card} />}
        {!card && !error && <p className="text-caption text-fg-muted">{t("mcp.loading")}</p>}
        {error && (
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" onClick={onClose} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t("mcp.action.cancel")}
        </button>
        <button
          type="button"
          onClick={() => void enable()}
          disabled={busy || blocked}
          className={PAGE_PRIMARY_BUTTON_CLASS}
        >
          {t("mcp.trust.enable")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}

/** 启用确认卡正文；对话里安装卡批准后的「信任并启用」也用它，两处展示同一份信息。 */
export function TrustCardBody({ card }: { card: McpTrustCard }) {
  const { t } = useTranslation("skills");
  const warningKey = TRUST_WARNING_KEYS[card.warningKey] ?? TRUST_WARNING_FALLBACK_KEY;
  const stdio = card.transport === TRANSPORT_STDIO;
  return (
    <>
      <InlineAlert tone="warning" icon={<AlertTriangle size={MCP_ICON_SIZE} />}>
        {t(warningKey)}
      </InlineAlert>
      {!stdio && card.allowPrivateNetwork && (
        <InlineAlert
          tone="danger"
          icon={<AlertTriangle size={MCP_ICON_SIZE} />}
          data-testid="mcp-trust-private-network"
        >
          {t("mcp.trust.warning.privateNetwork")}
        </InlineAlert>
      )}
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-caption">
        <dt className="text-fg-muted">{t("mcp.trust.transport")}</dt>
        <dd className="text-fg">{t(`mcp.transport.${card.transport}`, card.transport)}</dd>
        <dt className="text-fg-muted">{t("mcp.trust.tier")}</dt>
        <dd className="text-fg">{t(`mcp.tier.${card.tier}`, card.tier)}</dd>
        {stdio ? (
          <>
            <dt className="text-fg-muted">{t("mcp.trust.command")}</dt>
            <dd>
              <pre data-testid="mcp-trust-command" className={MONO_BLOCK_CLASS}>
                {[card.resolvedCommand ?? "", ...card.args].join("\n")}
              </pre>
            </dd>
            <dt className="text-fg-muted">{t("mcp.trust.cwd")}</dt>
            <dd className="break-all font-mono text-fg-secondary">
              {card.cwd ?? t("mcp.trust.cwdDefault")}
            </dd>
            <dt className="text-fg-muted">{t("mcp.trust.envNames")}</dt>
            <dd className="break-all font-mono text-fg-secondary">
              {card.envNames.length ? card.envNames.join(", ") : t("mcp.none")}
            </dd>
          </>
        ) : (
          <McpTrustRemoteRows card={card} />
        )}
        <dt className="text-fg-muted">{t("mcp.trust.fingerprint")}</dt>
        <dd className="break-all font-mono text-micro text-fg-subtle">{card.fingerprint ?? "-"}</dd>
      </dl>
      {card.dangers.length > 0 && (
        <div className="space-y-1.5" data-testid="mcp-trust-dangers">
          <p className="text-caption font-medium text-danger">
            {t(stdio ? "mcp.trust.dangerTitle" : "mcp.trust.dangerTitleRemote")}
          </p>
          <ul className="space-y-1">
            {card.dangers.map((hit, index) => (
              <li
                key={`${hit.kind}-${index}`}
                className="rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-caption text-danger"
              >
                <span className="font-medium">
                  {t(`mcp.danger.${KNOWN_DANGERS.has(hit.kind) ? hit.kind : "unknown"}`)}
                </span>
                <span className="ml-2 break-all font-mono">{hit.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {card.problems.length > 0 && (
        <InlineAlert tone="danger" role="alert">
          <p>{t("mcp.trust.problems")}</p>
          <ul className="mt-1 list-disc pl-4">
            {card.problems.map((problem) => (
              <li key={problem} className="break-all">
                {problem}
              </li>
            ))}
          </ul>
        </InlineAlert>
      )}
    </>
  );
}
