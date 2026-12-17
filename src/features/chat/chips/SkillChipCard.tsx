import { useTranslation } from "react-i18next";
import { useSkillChipStatus } from "../capability-mention/catalog/skillSnapshotStore";
import type { ChatChipCardActions } from "./ChatChip";
import { ChipCardLayout, type ChipCardStatus } from "./ChipCardLayout";

/**
 * 技能包裹的悬停卡（UIUX 稿第 3 节）：类型标签 + 名字、描述、「来源」一行（只写来源名：
 * Stabledge 库 / 第三方库 / 企业…），底部状态行：
 * - 可用 →「在能力页查看 ›」（等同双击）；
 * - 已停用 →「去启用 ›」（跳到能力页对应条目）；
 * - 清单里没有 →「已停用或已卸载」+「在能力页查看 ›」。
 * 只读技能清单里的名字、描述与来源，不读技能正文。
 */
export function SkillChipCard({ name, actions }: { name: string; actions: ChatChipCardActions }) {
  const { t } = useTranslation(["chat", "skills"]);
  const { reason, skill } = useSkillChipStatus(name);
  const status: ChipCardStatus =
    reason === "disabled"
      ? {
          tone: "off",
          text: t("chip.card.status.skillDisabled"),
          action: { label: t("composer.capMenu.fix.enable"), onClick: actions.open },
        }
      : {
          tone: reason === "missing" ? "off" : "ok",
          text:
            reason === "missing"
              ? t("chip.card.status.skillMissing")
              : t("chip.card.status.available"),
          action: { label: t("chip.card.viewInAbilities"), onClick: actions.open },
        };
  return (
    <ChipCardLayout
      testId="skill-chip-card"
      kindLabel={t("chip.skillCard.kind")}
      name={name}
      description={skill ? skill.description || t("composer.noDescription") : ""}
      rows={
        skill
          ? [{ label: t("chip.card.row.source"), value: t(`skills:source.${skill.source}`) }]
          : []
      }
      status={status}
    />
  );
}
