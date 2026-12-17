import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";

export interface StudioLocalModeDialogProps {
  /** 预览包里声明为本电脑模式的 Worker id。 */
  workers: readonly string[];
  confirming: boolean;
  onCancel: () => void;
  onConfirm: (selected: readonly string[]) => void;
}

/**
 * 预览前选择哪些 Worker 以本电脑模式运行。默认全不勾、一个不勾也能开始，
 * 所以不用 PreviewConfirmDialog 的 acknowledgement（那要求全勾才能确认）。
 * 勾选只存在本组件里，由调用方每次打开时重新挂载，不记住上次的选择。
 */
export function StudioLocalModeDialog({
  workers,
  confirming,
  onCancel,
  onConfirm,
}: StudioLocalModeDialogProps) {
  const { t } = useTranslation("kb");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (workerId: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(workerId);
      else next.delete(workerId);
      return next;
    });

  return (
    <PreviewConfirmDialog
      title={t("plugins.creator.studioLocalModeTitle")}
      description={t("plugins.creator.studioLocalModeDescription")}
      cancelLabel={t("plugins.creator.studioLocalModeCancel")}
      confirmLabel={t("plugins.creator.studioLocalModeConfirm")}
      danger={selected.size > 0}
      confirming={confirming}
      onCancel={onCancel}
      onConfirm={() => onConfirm(workers.filter((workerId) => selected.has(workerId)))}
    >
      <p className="mb-3 text-caption text-fg-muted">{t("plugins.creator.studioLocalModeHint")}</p>
      <ul className="space-y-2">
        {workers.map((workerId) => (
          <li key={workerId}>
            <label className="flex cursor-pointer items-center gap-2 text-caption text-fg">
              <input
                type="checkbox"
                checked={selected.has(workerId)}
                onChange={(event) => toggle(workerId, event.target.checked)}
              />
              <span className="break-all font-mono">{workerId}</span>
            </label>
          </li>
        ))}
      </ul>
    </PreviewConfirmDialog>
  );
}
