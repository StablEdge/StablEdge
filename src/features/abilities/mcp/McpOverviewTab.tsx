import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpServerDetail, McpTestResult } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { STATUS_UNTRUSTED } from "./constants";
import { mcpApi, mcpCodedErrorText, mcpErrorText } from "./mcpApi";
import { McpConfigEditor } from "./McpConfigEditor";
import { McpOAuthSection, showsOAuthSection } from "./McpOAuthSection";

/** 详情·概览：配置（可编辑）、启动指纹状态、协议代际、serverInfo、测试连接与连接控制。 */
export function McpOverviewTab({
  detail,
  onChanged,
  onRequestTrust,
  onDeleted,
}: {
  detail: McpServerDetail;
  onChanged: () => void;
  onRequestTrust: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("skills");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<McpTestResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = detail.record.id;
  const info = detail.record.serverInfo;
  const current = detail.trustCard.fingerprint;
  const trusted = detail.trustedFingerprint;
  const fingerprintState = !trusted ? "none" : trusted === current ? "match" : "changed";
  const untrusted = detail.summary.status === STATUS_UNTRUSTED;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      logger.error("[mcp] server action failed:", e);
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const runTest = () =>
    run(async () => {
      setTest(null);
      setTest(await mcpApi.testConnection(id));
    });

  const rows: [string, string][] = [
    [t("mcp.overview.protocol"), info?.protocolVersion ?? detail.record.protocolHint ?? "-"],
    [t("mcp.overview.serverName"), info?.title ?? info?.name ?? "-"],
    [t("mcp.overview.serverVersion"), info?.version ?? "-"],
    [t("mcp.overview.source"), t(`mcp.source.${detail.record.source}`, detail.record.source)],
  ];

  return (
    <div className="space-y-4">
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      <section className="space-y-2">
        <h4 className="text-body font-medium text-fg">{t("mcp.overview.fingerprint")}</h4>
        <InlineAlert
          tone={fingerprintState === "match" ? "success" : "warning"}
          actions={
            untrusted ? (
              <button
                type="button"
                onClick={onRequestTrust}
                className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              >
                {t("mcp.overview.reviewTrust")}
              </button>
            ) : undefined
          }
        >
          {t(`mcp.overview.fingerprintState.${fingerprintState}`)}
        </InlineAlert>
      </section>
      {showsOAuthSection(detail) && <McpOAuthSection detail={detail} onChanged={onChanged} />}
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 text-caption">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-muted">{label}</dt>
            <dd className="break-all font-mono text-fg-secondary">{value}</dd>
          </div>
        ))}
      </dl>
      {info?.instructions && (
        <section className="space-y-1">
          <h4 className="text-caption font-medium text-fg-muted">
            {t("mcp.overview.instructions")}
          </h4>
          <p className="max-h-32 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-surface px-3 py-2 text-caption text-fg-secondary">
            {info.instructions}
          </p>
          <p className="text-micro text-fg-subtle">{t("mcp.selfReported")}</p>
        </section>
      )}
      <section className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void runTest()}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.overview.test")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => mcpApi.restart(id))}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.overview.restart")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => mcpApi.stop(id))}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.overview.stop")}
        </button>
        {trusted && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => mcpApi.revokeTrust(id))}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            {t("mcp.overview.revokeTrust")}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
          className={`${SETTINGS_INLINE_ACTION_BUTTON_CLASS} text-danger`}
        >
          {t("mcp.overview.delete")}
        </button>
      </section>
      {test && <TestResultLine result={test} />}
      <McpConfigEditor detail={detail} onSaved={onChanged} />
      {confirmDelete && (
        <PreviewConfirmDialog
          title={t("mcp.overview.deleteTitle", { name: detail.summary.name })}
          description={t("mcp.overview.deleteDescription")}
          cancelLabel={t("mcp.action.cancel")}
          confirmLabel={t("mcp.overview.delete")}
          danger
          confirming={busy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() =>
            void (async () => {
              setBusy(true);
              try {
                await mcpApi.deleteServer(id);
                onDeleted();
              } catch (e) {
                setError(mcpErrorText(e));
              } finally {
                setBusy(false);
                setConfirmDelete(false);
              }
            })()
          }
        >
          <p className="break-all text-caption text-fg-muted">{detail.summary.name}</p>
        </PreviewConfirmDialog>
      )}
    </div>
  );
}

function TestResultLine({ result }: { result: McpTestResult }) {
  const { t } = useTranslation("skills");
  return (
    <InlineAlert tone={result.ok ? "success" : "danger"} role="status">
      <span data-testid="mcp-test-result">
        {result.ok
          ? t("mcp.overview.testOk", {
              ms: result.elapsedMs,
              tools: result.toolCount,
              protocol: result.protocolVersion ?? "-",
            })
          : t("mcp.overview.testFailed", {
              ms: result.elapsedMs,
              reason: result.error ? mcpCodedErrorText(t, result.error) : "-",
            })}
      </span>
    </InlineAlert>
  );
}
