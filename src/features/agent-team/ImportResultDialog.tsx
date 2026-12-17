import { useTranslation } from "react-i18next";
import { TriangleAlert, Upload } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  TEAM_MICRO_ICON_SIZE,
  TEAM_ORG_ICON_SIZE,
  TEAM_PANEL_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { TeamDialog } from "./TeamDialog";
import { hasMissing, type ImportOutcome } from "./teamTransferImport";
import { useMissingLines } from "./teamTransferText";

/** 导入结果：导进来了什么、哪些改了名、哪些能力本机没有、哪里没成功。 */
export function ImportResultDialog({
  outcome,
  error,
  failureText,
  onClose,
}: {
  outcome: ImportOutcome | null;
  error: string | null;
  failureText: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const missingLines = useMissingLines();
  const lacking = outcome?.roles.filter((role) => hasMissing(role.missing)) ?? [];
  const renamed = [...(outcome?.roles ?? []), ...(outcome?.team ? [outcome.team] : [])].filter(
    (item) => item.name !== item.originalName,
  );

  return (
    <TeamDialog
      title={t("agentTeam.transfer.resultTitle")}
      icon={<Upload size={TEAM_ORG_ICON_SIZE} />}
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={
        <>
          <span />
          <button type="button" onClick={onClose} className={TEAM_SECONDARY_BUTTON_CLASS}>
            {t("agentTeam.common.close")}
          </button>
        </>
      }
    >
      <div className="space-y-4" data-testid="team-import-result">
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        {outcome && outcome.roles.length > 0 && (
          <InlineAlert tone="success">
            {t("agentTeam.transfer.resultRoles", { count: outcome.roles.length })}
            {outcome.team && ` ${t("agentTeam.transfer.resultTeam", { name: outcome.team.name })}`}
          </InlineAlert>
        )}
        {failureText && (
          <InlineAlert tone="danger">
            {t("agentTeam.transfer.partialFailed", { error: failureText })}
          </InlineAlert>
        )}
        {renamed.length > 0 && (
          <ul className="space-y-1 text-caption text-fg-muted">
            {renamed.map((item) => (
              <li key={item.name}>
                {t("agentTeam.transfer.renamed", { from: item.originalName, to: item.name })}
              </li>
            ))}
          </ul>
        )}
        {lacking.length > 0 && (
          <section className={`${TEAM_PANEL_CLASS} p-4`}>
            <h4 className="mb-1 flex items-center gap-1.5 text-body font-medium text-warning">
              <TriangleAlert size={TEAM_MICRO_ICON_SIZE} />
              {t("agentTeam.transfer.missingTitle")}
            </h4>
            <p className="mb-3 text-caption text-fg-muted">
              {t("agentTeam.transfer.missingIntro")}
            </p>
            <ul className="space-y-2">
              {lacking.map((role) => (
                <li key={role.name} className="text-caption">
                  <span className="font-medium text-fg">{role.name}</span>
                  {missingLines(role.missing).map((line) => (
                    <span key={line} className="block text-fg-muted">
                      {line}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </TeamDialog>
  );
}
