/**
 * 离开有未保存修改的插件标签前的确认框（保存 / 放弃 / 取消）。复用 shared/ui 的
 * `PreviewConfirmDialog`（自带三按钮），由 open-with/OpenWithHost 全局挂一次。
 */
import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { cancelPluginLeave, discardPluginLeave, savePluginLeave } from "./pluginEditorLeaveActions";
import { usePluginEditorLeaveStore } from "./pluginEditorLeaveGuard";

export function PluginEditorLeaveConfirm() {
  const { t } = useTranslation("common");
  const pending = usePluginEditorLeaveStore((s) => s.pending);
  const saving = usePluginEditorLeaveStore((s) => s.saving);
  if (!pending) return null;
  return (
    <PreviewConfirmDialog
      title={t("pluginEditor.leave.title", { name: pending.name })}
      cancelLabel={t("action.cancel")}
      confirmLabel={saving ? t("pluginEditor.leave.saving") : t("pluginEditor.leave.save")}
      secondaryConfirmLabel={t("pluginEditor.leave.discard")}
      confirming={saving}
      onCancel={cancelPluginLeave}
      onConfirm={() => void savePluginLeave()}
      onSecondaryConfirm={discardPluginLeave}
    >
      <p className="break-all text-body text-fg-secondary" data-plugin-editor-leave={pending.path}>
        {t("pluginEditor.leave.message", { name: pending.name })}
      </p>
    </PreviewConfirmDialog>
  );
}
