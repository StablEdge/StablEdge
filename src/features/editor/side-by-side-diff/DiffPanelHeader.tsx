import { useTranslation } from "react-i18next";
import { X } from "../../../shared/ui/icons";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import { DIFF_BASE, DIFF_LAYOUT, type DiffBase, type DiffLayout } from "./constants";

const HEADER_ICON_SIZE = 13;
const CLOSE_BUTTON_CLASS =
  "flex h-6 items-center gap-1 rounded-md px-2 text-caption font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";

interface DiffPanelHeaderProps {
  base: DiffBase;
  /** 有本对话改动记录时才能选「本对话改动前」。 */
  canUseThreadBase: boolean;
  onBaseChange: (base: DiffBase) => void;
  layoutPref: DiffLayout;
  /** 选了并排但宽度不足、正临时显示单栏。 */
  narrowFallback: boolean;
  onLayoutChange: (layout: DiffLayout) => void;
  onClose: () => void;
}

/** 对比视图顶栏：左侧基准，右上角「并排 / 单栏」与退出对比。 */
export function DiffPanelHeader({
  base,
  canUseThreadBase,
  onBaseChange,
  layoutPref,
  narrowFallback,
  onLayoutChange,
  onClose,
}: DiffPanelHeaderProps) {
  const { t } = useTranslation("editor");
  const baseOptions = canUseThreadBase
    ? [
        { value: DIFF_BASE.THREAD, label: t("diff.baseThread") },
        { value: DIFF_BASE.HEAD, label: t("diff.baseHead") },
      ]
    : [{ value: DIFF_BASE.HEAD, label: t("diff.baseHead") }];
  const layoutOptions = [
    { value: DIFF_LAYOUT.SIDE_BY_SIDE, label: t("diff.sideBySide") },
    { value: DIFF_LAYOUT.INLINE, label: t("diff.inline") },
  ];

  return (
    <div
      data-testid="diff-panel-header"
      className="flex items-center gap-2 border-b border-line px-2 py-1"
    >
      <span className="shrink-0 text-caption text-fg-muted">{t("diff.base")}</span>
      <SegmentedChoice<DiffBase>
        compact
        ariaLabel={t("diff.base")}
        value={base}
        options={baseOptions}
        onChange={onBaseChange}
      />
      <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
        {narrowFallback ? t("diff.narrowFallback") : ""}
      </span>
      <SegmentedChoice<DiffLayout>
        compact
        ariaLabel={t("diff.layout")}
        value={layoutPref}
        options={layoutOptions}
        onChange={onLayoutChange}
      />
      <button
        type="button"
        onClick={onClose}
        className={CLOSE_BUTTON_CLASS}
        title={t("diff.close")}
      >
        <X size={HEADER_ICON_SIZE} />
        {t("diff.close")}
      </button>
    </div>
  );
}
