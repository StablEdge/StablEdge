import { useTranslation } from "react-i18next";
import { AppWindow, FolderOpen } from "../../shared/ui/icons";
import { logger } from "../../platform/log";
import { extOfPath } from "../../features/open-with/openChoices";
import { openWithSystem, revealPath } from "../../features/open-with/openWith";
import { fileHasTrait } from "./fileTypes";

const ACTION_CLASS =
  "flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";

/**
 * 应用内打不开的文件：说明 + 「系统默认程序打开」「在文件夹中显示」。
 * 危险类型（脚本 / 可执行）不给系统打开，宿主也会拦截。
 */
export function UnsupportedFileHint({ path, text }: { path: string; text: string }) {
  const { t } = useTranslation("chat");
  const dangerous = fileHasTrait(extOfPath(path), "dangerous");
  const run = (label: string, action: () => Promise<void>) => () =>
    void action().catch((error: unknown) => logger.warn(`[editor] ${label}`, path, error));

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-body text-fg-muted">
      <span>{text}</span>
      <div className="flex items-center gap-2">
        {dangerous ? null : (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={run("open system", () => openWithSystem(path))}
          >
            <AppWindow size={13} />
            {t("tool.openWithDefaultApp")}
          </button>
        )}
        <button
          type="button"
          className={ACTION_CLASS}
          onClick={run("reveal", () => revealPath(path))}
        >
          <FolderOpen size={13} />
          {t("tool.revealInFolder")}
        </button>
      </div>
    </div>
  );
}
