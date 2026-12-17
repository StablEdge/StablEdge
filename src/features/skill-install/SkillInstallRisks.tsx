import { AlertTriangle } from "../../shared/ui/icons";
import { RISK_LEVEL } from "./skillInstallConstants";
import type { SkillInstallRiskItem } from "./skillInstallModel";

interface SkillInstallRisksProps {
  risks: SkillInstallRiskItem[];
  confirmedRiskIds: Set<string>;
  onConfirmedChange: (next: Set<string>) => void;
}

/** 风险列表：高风险需勾选确认，其余只提示。没有风险时不渲染。 */
export function SkillInstallRisks({
  risks,
  confirmedRiskIds,
  onConfirmedChange,
}: SkillInstallRisksProps) {
  if (risks.length === 0) return null;
  return (
    <div className="space-y-2">
      {risks.map((risk) => (
        <label
          key={risk.code}
          className={`flex gap-2 rounded-lg p-3 ${
            risk.level === RISK_LEVEL.high
              ? "bg-danger-soft text-danger"
              : "bg-warning-soft text-warning"
          }`}
        >
          {risk.level === RISK_LEVEL.high ? (
            <input
              type="checkbox"
              checked={confirmedRiskIds.has(risk.code)}
              onChange={(event) => {
                const next = new Set(confirmedRiskIds);
                if (event.target.checked) next.add(risk.code);
                else next.delete(risk.code);
                onConfirmedChange(next);
              }}
            />
          ) : (
            <AlertTriangle size={16} className="shrink-0" />
          )}
          <span>
            <span className="block text-body font-medium">{risk.code}</span>
            <span className="block text-caption opacity-90">{risk.message}</span>
          </span>
        </label>
      ))}
    </div>
  );
}
