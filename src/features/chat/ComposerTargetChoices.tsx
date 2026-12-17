import { useTranslation } from "react-i18next";
import { X } from "../../shared/ui/icons";
import type { ComposerTarget } from "./composerTargets";

interface ComposerTargetChoicesProps {
  targets: readonly ComposerTarget[];
  onPick: (threadId: string) => void;
  onCancel: () => void;
  /** row：横向浮条里原地替换按钮；list：弹层 / 面板里纵向列出。 */
  layout: "row" | "list";
  /** 对话区里选中文字时，选区所在的对话排在提示里优先。 */
  sourceThreadId?: string | null;
  /** 提示语，默认「复制到哪个对话」。 */
  prompt?: string;
}

/** 在原地列出可写入的对话分屏让用户挑一个；不再叠一层弹层，避免被外层的点外部关闭吞掉。 */
export function ComposerTargetChoices({
  targets,
  onPick,
  onCancel,
  layout,
  sourceThreadId,
  prompt,
}: ComposerTargetChoicesProps) {
  const { t } = useTranslation("chat");
  const row = layout === "row";
  const label = prompt ?? t("composerTarget.prompt");

  return (
    <div
      role="group"
      aria-label={label}
      data-testid="composer-target-choices"
      className={row ? "flex items-center gap-1" : "flex flex-col gap-0.5"}
    >
      <span
        className={`shrink-0 text-caption text-fg-subtle ${row ? "pl-2 pr-1" : "px-2 pb-1 pt-0.5"}`}
      >
        {label}
      </span>
      {targets.map((target) => {
        const title = target.title || t("tabs.defaultTitle");
        const marker =
          target.threadId === sourceThreadId
            ? t("composerTarget.source")
            : target.focused
              ? t("composerTarget.focused")
              : null;
        return (
          <button
            key={target.threadId}
            type="button"
            title={title}
            onClick={() => onPick(target.threadId)}
            className={`flex min-w-0 items-center gap-1.5 rounded-lg text-left text-caption text-fg-secondary hover:bg-surface-hover hover:text-fg ${
              row ? "max-w-40 px-2 py-1.5" : "w-full px-2 py-1.5"
            }`}
          >
            <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded bg-surface-active px-1 text-micro font-medium tabular-nums text-fg-muted">
              {target.pane}
            </span>
            <span className="min-w-0 truncate">{title}</span>
            {marker && <span className="shrink-0 text-micro text-fg-subtle">{marker}</span>}
          </button>
        );
      })}
      <button
        type="button"
        aria-label={t("composerTarget.cancel")}
        title={t("composerTarget.cancel")}
        onClick={onCancel}
        className={`flex shrink-0 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-hover hover:text-fg ${
          row ? "h-7 w-7" : "gap-1.5 px-2 py-1.5 text-caption"
        }`}
      >
        <X size={14} aria-hidden="true" />
        {!row && t("composerTarget.cancel")}
      </button>
    </div>
  );
}
