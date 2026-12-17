import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpImportPreview } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { MCP_ADD_DEFAULT_MODE, type McpAddMode } from "./constants";
import { McpAddFormFields } from "./McpAddFormFields";
import { McpImportPreviewList } from "./McpImportPreviewList";
import {
  EMPTY_ADD_FORM,
  formIsComplete,
  formToImportText,
  nextForm,
  type McpAddForm,
} from "./mcpDraftText";
import { mcpApi, mcpErrorText } from "./mcpApi";

/**
 * 添加服务器：粘贴 JSON / 安装链接（默认）或表单（stdio / 远程），两种入口都先经宿主的导入预览，
 * 用户勾选后写入。写入后一律停用——启用要单独过确认卡。
 */
export function McpAddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { t } = useTranslation("skills");
  const [mode, setMode] = useState<McpAddMode>(MCP_ADD_DEFAULT_MODE);
  const [form, setForm] = useState<McpAddForm>(EMPTY_ADD_FORM);
  const [jsonText, setJsonText] = useState("");
  const [preview, setPreview] = useState<McpImportPreview | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sourceText = mode === "form" ? formToImportText(form) : jsonText;
  const canPreview = mode === "form" ? formIsComplete(form) : jsonText.trim().length > 0;

  const runPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await mcpApi.previewImport(sourceText);
      setPreview(result);
      setPreviewText(sourceText);
      setSelected(new Set(result.items.map((item) => item.name)));
    } catch (e) {
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const all = selected.size === preview.items.length;
      // 宿主写入时已是停用（§13.1「导入后全部是停用状态」），这里不再补关。
      await mcpApi.commitImport(previewText, all ? null : [...selected]);
      onAdded();
    } catch (e) {
      logger.error("[mcp] commit import failed:", e);
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const editSource = () => {
    setPreview(null);
    setError(null);
  };

  return (
    <AppModal onClose={onClose} variant="form">
      <AppModalHeader
        title={t("mcp.add.title")}
        description={t("mcp.add.description")}
        showClose
        closeLabel={t("mcp.action.cancel")}
      />
      <AppModalBody className="space-y-3">
        {preview ? (
          <McpImportPreviewList
            preview={preview}
            selected={selected}
            onToggle={(name, checked) =>
              setSelected((prev) => {
                const next = new Set(prev);
                if (checked) next.add(name);
                else next.delete(name);
                return next;
              })
            }
          />
        ) : (
          <>
            <SegmentedChoice<McpAddMode>
              value={mode}
              onChange={setMode}
              ariaLabel={t("mcp.add.mode")}
              options={[
                { value: "json", label: t("mcp.add.modeJson") },
                { value: "form", label: t("mcp.add.modeForm") },
              ]}
            />
            {mode === "form" ? (
              <McpAddFormFields
                form={form}
                onChange={(next) => setForm((prev) => nextForm(prev, next))}
              />
            ) : (
              <label className="block space-y-1">
                <span className="text-caption text-fg-muted">{t("mcp.add.jsonLabel")}</span>
                <textarea
                  value={jsonText}
                  onChange={(event) => setJsonText(event.target.value)}
                  rows={10}
                  spellCheck={false}
                  placeholder={t("mcp.add.jsonPlaceholder")}
                  className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
                />
              </label>
            )}
          </>
        )}
        {error && (
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        )}
      </AppModalBody>
      <AppModalFooter>
        {preview ? (
          <>
            <button
              type="button"
              onClick={editSource}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("mcp.add.back")}
            </button>
            <button
              type="button"
              onClick={() => void commit()}
              disabled={busy || selected.size === 0}
              className={PAGE_PRIMARY_BUTTON_CLASS}
            >
              {t("mcp.add.commit", { count: selected.size })}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onClose} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
              {t("mcp.action.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void runPreview()}
              disabled={busy || !canPreview}
              className={PAGE_PRIMARY_BUTTON_CLASS}
            >
              {t("mcp.add.preview")}
            </button>
          </>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
