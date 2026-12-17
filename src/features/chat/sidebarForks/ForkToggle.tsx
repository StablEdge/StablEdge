import { useTranslation } from "react-i18next";
import { ChevronRight } from "../../../shared/ui/icons";
import {
  FORK_CHEVRON_CLASS,
  FORK_CHEVRON_OPEN_CLASS,
  FORK_CHEVRON_SIZE,
  FORK_TOGGLE_CLASS,
} from "./constants";

interface ForkToggleProps {
  open: boolean;
  count: number;
  onToggle: () => void;
}

/** fork 分组原对话行尾的展开钮：收起时显示子对话数 + chevron，展开时 chevron 转向下。 */
export function ForkToggle({ open, count, onToggle }: ForkToggleProps) {
  const { t } = useTranslation("workspace");
  const label = open ? t("sidebar.forkCollapse") : t("sidebar.forkExpand");
  const countLabel = t("sidebar.forkCount", { count });
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${label} · ${countLabel}`}
      title={`${label} · ${countLabel}`}
      data-testid="sidebar-fork-toggle"
      // 按下展开钮不应启动整行的拖拽引用。
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onToggle}
      className={FORK_TOGGLE_CLASS}
    >
      {!open && <span data-testid="sidebar-fork-count">{count}</span>}
      <ChevronRight
        size={FORK_CHEVRON_SIZE}
        aria-hidden="true"
        className={`${FORK_CHEVRON_CLASS} ${open ? FORK_CHEVRON_OPEN_CLASS : ""}`}
      />
    </button>
  );
}
