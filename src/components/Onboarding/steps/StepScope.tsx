import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AccessScope } from "../../../stores/configStore";
import { ShieldCheck, Shield, Globe } from "../../../shared/ui/icons";

interface StepScopeProps {
  scope: AccessScope;
  onScopeChange: (s: AccessScope) => void;
}

export function StepScope({ scope, onScopeChange }: StepScopeProps) {
  const { t } = useTranslation("onboarding");

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 mb-2">
        <ShieldCheck size={20} className="text-brand-500" />
        <h2 className="text-subtitle font-medium text-fg">{t("scope.title")}</h2>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <ScopeCard
          active={scope === "restricted"}
          onClick={() => onScopeChange("restricted")}
          icon={<Shield size={24} className="text-info" />}
          title={t("scope.restricted.title")}
          desc={t("scope.restricted.desc")}
          badge={t("scope.restricted.badge")}
          badgeColor="bg-info-soft text-info"
        />
        <ScopeCard
          active={scope === "full"}
          onClick={() => onScopeChange("full")}
          icon={<Globe size={24} className="text-warning" />}
          title={t("scope.full.title")}
          desc={t("scope.full.desc")}
          badge={t("scope.full.badge")}
          badgeColor="bg-warning-soft text-warning"
        />
      </div>
    </div>
  );
}

function ScopeCard({
  active,
  onClick,
  icon,
  title,
  desc,
  badge,
  badgeColor,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  desc: string;
  badge: string;
  badgeColor: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`text-left rounded-2xl border-2 p-5 transition-all duration-200 ${
        active
          ? "border-brand-500 bg-brand-50/50 dark:bg-brand-500/10 shadow-sm"
          : "border-line-neutral hover:border-line-neutral-hover"
      }`}
    >
      <div className="flex items-start justify-between mb-3">
        {icon}
        <span className={`text-caption font-medium px-2 py-0.5 rounded-full ${badgeColor}`}>
          {badge}
        </span>
      </div>
      <h3 className="text-body font-semibold text-fg mb-1.5">{title}</h3>
      <p className="text-caption text-fg-muted leading-relaxed">{desc}</p>
    </button>
  );
}
