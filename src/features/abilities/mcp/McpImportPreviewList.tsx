import { useTranslation } from "react-i18next";
import { KeyRound } from "../../../shared/ui/icons";
import type { McpImportPreview } from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { MCP_ICON_SIZE, TRANSPORT_STDIO } from "./constants";
import { CREDENTIAL_KIND_I18N_PREFIX } from "./constantsCredentials";

/**
 * 导入预览：逐条展示解析结果、将移入钥匙串的密钥名、不支持的字段、重名处理。
 * 只显示密钥名，值不回前端。
 */
export function McpImportPreviewList({
  preview,
  selected,
  onToggle,
}: {
  preview: McpImportPreview;
  selected: ReadonlySet<string>;
  onToggle: (name: string, checked: boolean) => void;
}) {
  const { t } = useTranslation("skills");
  return (
    <div className="space-y-2" data-testid="mcp-import-preview">
      {preview.errors.length > 0 && (
        <InlineAlert tone="danger" role="alert">
          <ul className="list-disc pl-4">
            {preview.errors.map((error) => (
              <li key={error} className="break-all">
                {error}
              </li>
            ))}
          </ul>
        </InlineAlert>
      )}
      {preview.items.length === 0 && preview.errors.length === 0 && (
        <p className="text-caption text-fg-muted">{t("mcp.import.empty")}</p>
      )}
      <ul className="space-y-2">
        {preview.items.map((item) => {
          const stdio = (item.draft.transport ?? TRANSPORT_STDIO) === TRANSPORT_STDIO;
          const target = stdio
            ? [item.draft.command ?? "", ...(item.draft.args ?? [])].join(" ")
            : (item.draft.url ?? "");
          const headerNames = stdio ? [] : Object.keys(item.draft.headers ?? {});

          return (
            <li
              key={item.name}
              data-testid="mcp-import-item"
              className="rounded-lg border border-line bg-surface px-3 py-2"
            >
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.has(item.name)}
                  onChange={(event) => onToggle(item.name, event.target.checked)}
                  aria-label={t("mcp.import.select", { name: item.name })}
                />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-body font-medium text-fg">{item.name}</span>
                    <ToneTag tone="neutral">
                      {t(`mcp.transport.${item.draft.transport ?? TRANSPORT_STDIO}`)}
                    </ToneTag>
                    {item.renamed && (
                      <ToneTag tone="warning">
                        {t("mcp.import.renamed", { original: item.originalName })}
                      </ToneTag>
                    )}
                    {item.conflict && !item.renamed && (
                      <ToneTag tone="warning">{t("mcp.import.conflict")}</ToneTag>
                    )}
                  </span>
                  <span className="block break-all font-mono text-caption text-fg-secondary">
                    {target}
                  </span>
                  {headerNames.length > 0 && (
                    <span className="block break-all text-caption text-fg-muted">
                      {t("mcp.import.headerNames", { names: headerNames.join(", ") })}
                    </span>
                  )}
                  {!stdio && item.draft.noSystemProxy && (
                    <span className="block text-caption text-warning">
                      {t("mcp.form.noSystemProxy")}
                    </span>
                  )}
                  {!stdio && item.draft.allowPrivateNetwork && (
                    <span className="block text-caption text-danger">
                      {t("mcp.form.allowPrivateNetwork")}
                    </span>
                  )}
                  {item.secretKeys.length > 0 && (
                    <span className="flex flex-wrap items-center gap-1.5 text-caption text-fg-muted">
                      <KeyRound size={MCP_ICON_SIZE} className="shrink-0" />
                      {t("mcp.import.secretKeys")}
                      {item.secretKeys.map((key) => {
                        const meta = item.draft.credentials?.[key];
                        return (
                          <span key={key} className="inline-flex items-center gap-1">
                            <code className="font-mono text-fg-secondary">{key}</code>
                            {meta && (
                              <ToneTag tone="info">
                                {t(`${CREDENTIAL_KIND_I18N_PREFIX}${meta.kind}`)}
                              </ToneTag>
                            )}
                          </span>
                        );
                      })}
                    </span>
                  )}
                  {item.unsupported.length > 0 && (
                    <span className="block text-caption text-warning">
                      {t("mcp.import.unsupported", { fields: item.unsupported.join(", ") })}
                    </span>
                  )}
                  {item.warnings.map((warning) => (
                    <span key={warning} className="block break-all text-caption text-warning">
                      {warning}
                    </span>
                  ))}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {preview.items.length > 0 && (
        <p className="text-micro text-fg-subtle">{t("mcp.import.disabledAfter")}</p>
      )}
    </div>
  );
}
