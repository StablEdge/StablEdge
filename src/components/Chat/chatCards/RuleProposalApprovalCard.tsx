import { FileWarning } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { RuleProposalApprovalPayload } from "./ruleProposalApprovalPayload";
import { CHAT_INSET_CLASS } from "../../../features/chat/surface/chatSurfaceStyles";

const HASH_VISIBLE_CHARS = 19;

interface RuleProposalApprovalCardProps {
  payload: RuleProposalApprovalPayload;
}

export function RuleProposalApprovalCard({ payload }: RuleProposalApprovalCardProps) {
  const { t } = useTranslation("chat");
  return (
    <div className="px-4 py-2">
      <div className="mb-2 flex items-center gap-2 text-caption text-fg-secondary">
        <FileWarning size={14} className="text-fg-muted" />
        <span className="font-medium">{payload.targetPath}</span>
        <span className="text-micro text-fg-muted">
          {payload.memberName} · {payload.targetBackend}
        </span>
        <span className="text-micro text-fg-muted">
          {payload.tracked ? "Git tracked" : "Untracked"}
        </span>
      </div>
      <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-micro text-fg-muted">
        <span>
          {t("ruleProposal.scope", { scope: payload.scopeRoot || t("ruleProposal.memberRoot") })}
        </span>
        <span>
          {payload.targetKind === "override"
            ? t("ruleProposal.overrideRule")
            : t("ruleProposal.standardRule")}
        </span>
        {payload.overrideImpact && (
          <span className="font-medium text-fg-secondary">{t("ruleProposal.overrideImpact")}</span>
        )}
      </div>
      <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-caption text-fg-muted">
        <span>before {shortHash(payload.beforeHash)}</span>
        <span>after {shortHash(payload.afterHash)}</span>
        <span>chain {shortHash(payload.chainRevision)}</span>
      </div>
      {payload.inheritedRules.length > 0 && (
        <div className="mb-2 text-caption text-fg-muted">
          {t("ruleProposal.inheritedRules", {
            rules: payload.inheritedRules.map((rule) => rule.relativePath).join(", "),
          })}
        </div>
      )}
      {payload.replacesLegacy.length > 0 && (
        <div className="mb-2 text-caption font-medium text-fg-secondary">
          {t("ruleProposal.replacesLegacy", { paths: payload.replacesLegacy.join(", ") })}
        </div>
      )}
      <pre
        aria-label="Host generated rule proposal diff"
        className={`${CHAT_INSET_CLASS} max-h-72 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-caption text-fg-secondary`}
      >
        {payload.unifiedDiff}
      </pre>
    </div>
  );
}

function shortHash(value: string): string {
  return value.slice(0, HASH_VISIBLE_CHARS);
}
