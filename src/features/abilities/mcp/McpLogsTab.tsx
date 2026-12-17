import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpLogs } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { mcpApi, mcpErrorText } from "./mcpApi";

const LOG_BLOCK_CLASS =
  "max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface px-3 py-2 font-mono text-micro text-fg-secondary";
const TABLE_CELL_CLASS = "px-2 py-1 text-left";

/** 详情·日志：stderr（宿主已打码）、连接事件、最近调用；「导出诊断」生成脱敏 JSON。 */
export function McpLogsTab({ serverId }: { serverId: string }) {
  const { t } = useTranslation("skills");
  const [logs, setLogs] = useState<McpLogs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const locale = getLocale();
  const time = (ms: number) => formatDateTime(ms, locale);

  const load = useCallback(async () => {
    try {
      setLogs(await mcpApi.getLogs(serverId));
      setError(null);
    } catch (e) {
      setError(mcpErrorText(e));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportDiagnostics = async () => {
    setError(null);
    try {
      setExported(await mcpApi.exportDiagnostics(serverId));
    } catch (e) {
      setError(mcpErrorText(e));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void load()}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.logs.refresh")}
        </button>
        <button
          type="button"
          onClick={() => void exportDiagnostics()}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("mcp.logs.export")}
        </button>
      </div>
      {exported && (
        <InlineAlert tone="success" role="status">
          {t("mcp.logs.exported", { path: exported })}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      {logs && (
        <>
          <section className="space-y-1">
            <h4 className="text-caption font-medium text-fg-muted">{t("mcp.logs.events")}</h4>
            {logs.events.length === 0 ? (
              <p className="text-caption text-fg-subtle">{t("mcp.none")}</p>
            ) : (
              <ul className={LOG_BLOCK_CLASS}>
                {logs.events.map((event, index) => (
                  <li key={`${event.atMs}-${index}`}>
                    <span className="tabular-nums text-fg-subtle">{time(event.atMs)}</span>{" "}
                    <span className="text-fg">{t(`mcp.logEvent.${event.kind}`, event.kind)}</span>{" "}
                    {event.message}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="space-y-1">
            <h4 className="text-caption font-medium text-fg-muted">{t("mcp.logs.stderr")}</h4>
            <pre className={LOG_BLOCK_CLASS}>
              {logs.stderr.length ? logs.stderr.join("\n") : t("mcp.none")}
            </pre>
          </section>
          <section className="space-y-1">
            <h4 className="text-caption font-medium text-fg-muted">
              {t("mcp.logs.calls", { count: logs.recentCalls.length })}
            </h4>
            <div className="max-h-64 overflow-auto rounded-md border border-line">
              <table className="w-full text-caption">
                <thead className="bg-surface-elevated text-fg-muted">
                  <tr>
                    <th className={TABLE_CELL_CLASS}>{t("mcp.logs.col.time")}</th>
                    <th className={TABLE_CELL_CLASS}>{t("mcp.logs.col.tool")}</th>
                    <th className={TABLE_CELL_CLASS}>{t("mcp.logs.col.duration")}</th>
                    <th className={TABLE_CELL_CLASS}>{t("mcp.logs.col.size")}</th>
                    <th className={TABLE_CELL_CLASS}>{t("mcp.logs.col.approval")}</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums text-fg-secondary">
                  {logs.recentCalls.map((call, index) => (
                    <tr key={`${call.atMs}-${index}`} className="border-t border-line">
                      <td className={TABLE_CELL_CLASS}>{time(call.atMs)}</td>
                      <td className={TABLE_CELL_CLASS}>{call.tool}</td>
                      <td className={TABLE_CELL_CLASS}>
                        {t("mcp.logs.ms", { ms: call.durationMs })}
                      </td>
                      <td className={TABLE_CELL_CLASS}>{call.resultBytes}</td>
                      <td className={TABLE_CELL_CLASS}>
                        {t(`mcp.audit.${call.approval}`, call.approval)}
                        {call.errorCode && (
                          <span className="ml-1 text-danger">{call.errorCode}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
