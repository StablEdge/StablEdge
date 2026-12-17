import { AlertTriangle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

/**
 * 项目抽屉头上的「找不到文件夹」感叹号。传了 `onRelocate`（本地项目）时是按钮：点它重新定位，
 * 不展开 / 收起抽屉；没传时只是标记。
 */
export function RelocateAlertButton({ onRelocate }: { onRelocate?: () => void }) {
  const { t } = useTranslation("workspace");
  if (!onRelocate) {
    return (
      <AlertTriangle
        size={12}
        className="shrink-0 text-warning"
        role="img"
        aria-label={t("relocate.folderMissing")}
      />
    );
  }
  const label = t("relocate.alertTooltip");
  return (
    <button
      type="button"
      data-testid="workspace-relocate-alert"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onRelocate();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="-m-0.5 shrink-0 rounded p-0.5 text-warning transition-colors hover:bg-surface-hover"
    >
      <AlertTriangle size={12} />
    </button>
  );
}
