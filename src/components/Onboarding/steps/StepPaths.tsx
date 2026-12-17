import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Database } from "../../../shared/ui/icons";

interface StepPathsProps {
  kbPath: string;
  onKbPick: () => void;
  onKbChange: (v: string) => void;
}

export function StepPaths({ kbPath, onKbPick, onKbChange }: StepPathsProps) {
  const { t } = useTranslation("onboarding");

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 mb-2">
        <FolderOpen size={20} className="text-brand-500" />
        <h2 className="text-subtitle font-medium text-fg">{t("paths.title")}</h2>
      </div>
      <PathInput
        icon={<Database size={16} className="text-info" />}
        label={t("paths.kbLabel")}
        placeholder={t("paths.placeholder")}
        browseLabel={t("paths.browse")}
        value={kbPath}
        onChange={onKbChange}
        onPick={onKbPick}
      />
    </div>
  );
}

function PathInput({
  icon,
  label,
  desc,
  placeholder,
  browseLabel,
  value,
  onChange,
  onPick,
}: {
  icon: ReactNode;
  label: string;
  desc?: string;
  placeholder: string;
  browseLabel: string;
  value: string;
  onChange: (v: string) => void;
  onPick: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {icon}
        <span className="text-body font-medium text-fg-secondary">{label}</span>
      </div>
      {desc ? <p className="text-caption text-fg-subtle pl-6">{desc}</p> : null}
      <div className="flex gap-2 pl-6">
        <input
          data-testid="onboarding-kb-path"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 px-3 py-2 text-body bg-surface-neutral border border-line-neutral rounded-xl text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-brand-500/50 transition-all"
          placeholder={placeholder}
        />
        <button
          onClick={onPick}
          className="px-3 py-2 text-body border border-line-neutral rounded-xl text-fg-muted hover:bg-surface-neutral-muted transition-colors"
        >
          {browseLabel}
        </button>
      </div>
    </div>
  );
}
