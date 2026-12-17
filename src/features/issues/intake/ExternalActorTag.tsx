import { useTranslation } from "react-i18next";
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "../constants";
import { isExternalActor } from "./actorTrust";

/** 「外部人员」标签（Q308）：公开仓库里外部人员提的单，挂在待接入卡片与任务卡片上；其余不渲染。 */
export function ExternalActorTag({ subject }: { subject: IntakeItem | IssueRecord }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!isExternalActor(subject)) return null;
  return (
    <ToneTag tone="warning" title={t("issues.intake.externalActorHint")}>
      {t("issues.intake.externalActor")}
    </ToneTag>
  );
}
