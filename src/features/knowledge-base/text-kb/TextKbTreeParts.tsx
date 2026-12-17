/** 目录树行内的小部件：操作按钮、索引状态、拖动排序的落点提示线。 */
import { AlertTriangle, Clock, type LucideIcon } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { DocumentIndexStatus } from "../../../api/storageDocumentsTypes";
import type { DropPosition } from "./useSiblingDrag";

export const TREE_ICON_SIZE = 14;
const ACTION_CLASS =
  "rounded p-0.5 text-fg-subtle opacity-0 transition-opacity hover:text-fg group-hover:opacity-100 focus:opacity-100";
const DROP_LINE_CLASS = "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-brand";

export function RowAction(props: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      className={`${ACTION_CLASS} ${props.danger ? "hover:text-danger" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        props.onClick();
      }}
    >
      <Icon size={TREE_ICON_SIZE} />
    </button>
  );
}

export function StatusBadge({ status }: { status: DocumentIndexStatus | undefined }) {
  const { t } = useTranslation("kb");
  if (status === "pending") {
    return (
      <span title={t("text.status.pending")} className="shrink-0 text-fg-subtle">
        <Clock size={TREE_ICON_SIZE} aria-label={t("text.status.pending")} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span title={t("text.status.failed")} className="shrink-0 text-danger">
        <AlertTriangle size={TREE_ICON_SIZE} aria-label={t("text.status.failed")} />
      </span>
    );
  }
  return null;
}

/** 拖动经过时在目标行上沿或下沿画一条线，表示松手后放到它之前还是之后。 */
export function DropIndicator({ position }: { position: DropPosition | null }) {
  if (!position) return null;
  return (
    <span
      data-testid="kb-drop-indicator"
      data-position={position}
      className={`${DROP_LINE_CLASS} ${position === "before" ? "top-0" : "bottom-0"}`}
    />
  );
}
