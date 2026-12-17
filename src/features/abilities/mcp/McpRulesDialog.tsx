import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpRuleView } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { mcpApi, mcpErrorText } from "./mcpApi";

/** 信任与规则管理：全部「始终允许 / 拒绝」规则逐条撤销；「重置全部 MCP 选择」。 */
export function McpRulesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("skills");
  const [rules, setRules] = useState<McpRuleView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const locale = getLocale();

  const load = useCallback(async () => {
    try {
      setRules(await mcpApi.listRules());
      setError(null);
    } catch (e) {
      setError(mcpErrorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal onClose={onClose} variant="form">
      <AppModalHeader
        title={t("mcp.rules.title")}
        description={t("mcp.rules.description")}
        showClose
        closeLabel={t("mcp.action.close")}
      />
      <AppModalBody className="space-y-3">
        {notice && (
          <InlineAlert tone="success" role="status">
            {notice}
          </InlineAlert>
        )}
        {error && (
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        )}
        {rules && rules.length === 0 && (
          <p className="text-caption text-fg-muted">{t("mcp.rules.empty")}</p>
        )}
        <ul className="divide-y divide-line rounded-lg border border-line">
          {(rules ?? []).map((rule) => (
            <li
              key={rule.id}
              data-testid="mcp-rule-row"
              className="flex items-center gap-2 px-3 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <code className="break-all font-mono text-caption text-fg">{rule.pattern}</code>
                  <ToneTag tone={rule.kind === "allow" ? "success" : "warning"}>
                    {t(`mcp.ruleKind.${rule.kind}`, rule.kind)}
                  </ToneTag>
                  {rule.paused && <ToneTag tone="neutral">{t("mcp.rules.paused")}</ToneTag>}
                </span>
                <span className="block text-micro tabular-nums text-fg-subtle">
                  {rule.serverName} · {formatDateTime(rule.createdAtMs, locale)}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => mcpApi.deleteRule(rule.id))}
                className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              >
                {t("mcp.rules.revoke")}
              </button>
            </li>
          ))}
        </ul>
      </AppModalBody>
      <AppModalFooter align="between">
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmReset(true)}
          className={`${SETTINGS_INLINE_ACTION_BUTTON_CLASS} text-danger`}
        >
          {t("mcp.rules.reset")}
        </button>
        <button type="button" onClick={onClose} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t("mcp.action.close")}
        </button>
      </AppModalFooter>
      {confirmReset && (
        <PreviewConfirmDialog
          title={t("mcp.rules.resetTitle")}
          description={t("mcp.rules.resetDescription")}
          cancelLabel={t("mcp.action.cancel")}
          confirmLabel={t("mcp.rules.reset")}
          danger
          confirming={busy}
          onCancel={() => setConfirmReset(false)}
          onConfirm={() =>
            void act(async () => {
              const count = await mcpApi.resetChoices();
              setNotice(t("mcp.rules.resetDone", { count }));
              setConfirmReset(false);
            })
          }
        >
          <p className="text-caption text-fg-muted">{t("mcp.rules.resetHint")}</p>
        </PreviewConfirmDialog>
      )}
    </AppModal>
  );
}
