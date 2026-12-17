import { useTranslation } from "react-i18next";
import { GitCompareArrows } from "../../../shared/ui/icons";
import type { FileEditorTab } from "../../../stores/editorStore";
import { ToolbarLabel } from "../../../shared/ui/toolbar";
import { canShowFileDiff, useDiffViewEntry, useDiffViewStore } from "./diffViewStore";

const ICON_SIZE = 13;
const BUTTON_BASE_CLASS =
  "flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-caption font-medium transition-colors";
const BUTTON_IDLE_CLASS = `${BUTTON_BASE_CLASS} text-fg-secondary hover:bg-surface-hover hover:text-fg`;
const BUTTON_ACTIVE_CLASS = `${BUTTON_BASE_CLASS} bg-surface-active text-fg`;

/** 文件工具条上的「对比」开关：以并排视图打开当前文件，再点回到普通编辑器。 */
export function DiffToggleButton({ tab }: { tab: FileEditorTab }) {
  const { t } = useTranslation("editor");
  const active = !!useDiffViewEntry(tab.path);
  const open = useDiffViewStore((s) => s.open);
  const close = useDiffViewStore((s) => s.close);
  if (!canShowFileDiff(tab)) return null;
  return (
    <button
      type="button"
      data-testid="editor-diff-toggle"
      aria-pressed={active}
      onClick={() => (active ? close(tab.path) : open(tab.path))}
      className={active ? BUTTON_ACTIVE_CLASS : BUTTON_IDLE_CLASS}
      title={t("diff.openTitle")}
    >
      <GitCompareArrows size={ICON_SIZE} />
      <ToolbarLabel>{t("diff.open")}</ToolbarLabel>
    </button>
  );
}
