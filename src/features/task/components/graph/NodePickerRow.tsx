/**
 * 节点选择层的一行：图标 + 节点名 + 右侧连接说明。
 * 能接：写明会接到新节点哪个口；接不上：置灰、不可点，写明它要（或只出）哪些类型。
 */
import { useTranslation } from "react-i18next";

import { getIcon } from "../../../flow/canvas/iconMap";
import {
  describeNodePickerHint,
  type NodePickerCandidate,
  type NodePickerDirection,
} from "./nodePickerCandidates";

interface NodePickerRowProps {
  candidate: NodePickerCandidate;
  direction: NodePickerDirection;
  label: string;
  active: boolean;
  onHover: (nodeType: string) => void;
  onSelect: (nodeType: string) => void;
}

export function NodePickerRow({
  candidate,
  direction,
  label,
  active,
  onHover,
  onSelect,
}: NodePickerRowProps) {
  const { t } = useTranslation("tasks");
  const Icon = getIcon(candidate.icon);
  const disabled = candidate.port === null;
  const hint = describeNodePickerHint(candidate, direction, (key, options) => t(key, options));

  const tone = disabled
    ? "cursor-not-allowed text-fg-subtle"
    : active
      ? "bg-surface-hover text-fg"
      : "text-fg";

  return (
    <button
      type="button"
      disabled={disabled}
      data-picker-type={candidate.type}
      data-active={active || undefined}
      // 不抢搜索框焦点；选中放在 click 上，免得松手的 click 落到弹层下面的画布上。
      onPointerDown={(event) => event.preventDefault()}
      onMouseEnter={() => {
        if (!disabled) onHover(candidate.type);
      }}
      onClick={() => onSelect(candidate.type)}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption transition-colors ${tone}`}
    >
      {Icon && <Icon size={14} className="shrink-0 text-fg-muted" />}
      <span className="min-w-0 truncate">{label}</span>
      {hint && <span className="ml-auto shrink-0 text-micro text-fg-subtle">{hint}</span>}
    </button>
  );
}
