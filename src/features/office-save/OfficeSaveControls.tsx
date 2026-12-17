import { Save } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { getModKeyLabel } from "../../i18n/modKey";
import { ToolbarLabel } from "../../shared/ui/toolbar";
import { useChatStore } from "../../stores/chatStore";
import { usePendingEditTarget } from "../editor/pending-edits/usePendingEditTarget";

/**
 * Office 编辑器工具栏里的保存按钮 + 保存失败原因 + 「对话也在改这个文件」提示。
 *
 * 对话改动只做只读探测：不写 pending-edits，也不阻止保存；保存后 Agent 的待审改动
 * 仍按原流程保留 / 撤销。
 */
export function OfficeSaveControls({
  path,
  dirty,
  saving,
  saveError,
  onSave,
}: {
  path: string;
  dirty: boolean;
  saving: boolean;
  saveError: string;
  onSave: () => void;
}) {
  const { t } = useTranslation("editor");
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const pending = usePendingEditTarget(path, activeThreadId);
  const shortcut = `${getModKeyLabel()}+S`;

  return (
    <>
      {pending.change && (
        <span className="text-micro text-fg-muted" title={t("office.save.agentEditingTitle")}>
          {pending.ownerLabel
            ? t("office.save.agentEditingOther", { name: pending.ownerLabel })
            : t("office.save.agentEditing")}
        </span>
      )}
      {saveError && (
        <span className="max-w-64 truncate text-micro text-warning" title={saveError} role="alert">
          {t("office.save.failed", { reason: saveError })}
        </span>
      )}
      <button
        type="button"
        disabled={!dirty || saving}
        onClick={onSave}
        title={t("office.save.title", { shortcut })}
        aria-label={t("office.save.button")}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-line px-2 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <Save size={14} />
        <ToolbarLabel>{saving ? t("office.save.saving") : t("office.save.button")}</ToolbarLabel>
      </button>
    </>
  );
}
