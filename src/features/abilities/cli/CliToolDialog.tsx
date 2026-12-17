import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CliToolEntry } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { cliApi, cliErrorText } from "./cliApi";
import {
  EMPTY_CLI_FORM,
  formFromTool,
  formToInput,
  formToPatch,
  hasFormIssues,
  validateCliForm,
  type CliFormIssues,
  type CliToolForm,
} from "./cliForm";
import { CliToolFormFields } from "./CliToolFormFields";

export interface CliToolDialogProps {
  /** 传了就是编辑这个条目，不传是手动添加。 */
  tool: CliToolEntry | null;
  onClose: () => void;
  /** 写入成功，带回宿主返回的最新全量列表。 */
  onSaved: (tools: CliToolEntry[]) => void;
}

/** 手动添加 / 编辑一个 CLI：先在前端校验格式，再交宿主写入并检测。 */
export function CliToolDialog({ tool, onClose, onSaved }: CliToolDialogProps) {
  const { t } = useTranslation("skills");
  const editing = tool !== null;
  const [form, setForm] = useState<CliToolForm>(tool ? formFromTool(tool) : EMPTY_CLI_FORM);
  const [issues, setIssues] = useState<CliFormIssues | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (next: CliToolForm) => {
    setForm(next);
    if (issues) setIssues(validateCliForm(next));
  };

  const submit = async () => {
    const found = validateCliForm(form);
    setIssues(found);
    if (hasFormIssues(found)) return;
    setBusy(true);
    setError(null);
    try {
      const next = tool
        ? await cliApi.update(tool.name, formToPatch(form))
        : await cliApi.add(formToInput(form));
      onSaved(next);
    } catch (e) {
      logger.error("[cli] save failed:", e);
      setError(cliErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal onClose={onClose} variant="form">
      <AppModalHeader
        title={tool ? t("cli.dialog.editTitle", { name: tool.name }) : t("cli.dialog.addTitle")}
        description={t("cli.dialog.description")}
        showClose
        closeLabel={t("cli.action.cancel")}
      />
      <AppModalBody className="space-y-3">
        <CliToolFormFields form={form} editing={editing} issues={issues} onChange={change} />
        {error && (
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" onClick={onClose} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t("cli.action.cancel")}
        </button>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy}
          className={PAGE_PRIMARY_BUTTON_CLASS}
        >
          {editing ? t("cli.action.save") : t("cli.action.add")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
