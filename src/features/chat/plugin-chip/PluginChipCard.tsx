/**
 * 插件包裹的悬停卡：已发气泡（`PluginChipPill`）与输入框（`useComposerChipCard`）共用同一份内容。
 * 展示事实的取值顺序见 `pluginChipFacts`。
 */
import { useTranslation } from "react-i18next";
import type { PluginChipRef } from "../../../entities/chat";
import { ChipCardLayout, type ChipCardFlag, type ChipCardTone } from "../chips/ChipCardLayout";
import { PLUGIN_CHIP_I18N, type PluginChipStatus } from "./constants";
import { openPluginChip, usePluginChipFacts, type PluginChipFacts } from "./pluginChipFacts";

const STATUS_TONE: Record<PluginChipStatus, ChipCardTone> = {
  ok: "ok",
  disabled: "off",
  removed: "off",
};
const STATUS_TEXT_KEY: Record<PluginChipStatus, string> = {
  ok: PLUGIN_CHIP_I18N.STATUS_OK,
  disabled: PLUGIN_CHIP_I18N.STATUS_DISABLED,
  removed: PLUGIN_CHIP_I18N.STATUS_REMOVED,
};

export interface PluginChipCardViewProps {
  reference: PluginChipRef;
  facts: PluginChipFacts;
  /** 有打开目标时卡片底部给「打开 ›」。 */
  onOpen?: () => void;
}

/** 卡片内容（纯展示）：标题、说明、「未验证」、插件名、发布者（有才显示）、状态。 */
export function PluginChipCardView({ reference, facts, onOpen }: PluginChipCardViewProps) {
  const { t } = useTranslation("chat");
  const { decl, status } = facts;
  const flags: ChipCardFlag[] = facts.verified
    ? []
    : [{ label: t(PLUGIN_CHIP_I18N.UNVERIFIED), danger: true }];
  const rows = [
    ...(facts.pluginName
      ? [{ label: t(PLUGIN_CHIP_I18N.CARD_PLUGIN), value: facts.pluginName }]
      : []),
    ...(facts.publisher
      ? [{ label: t(PLUGIN_CHIP_I18N.CARD_PUBLISHER), value: facts.publisher }]
      : []),
  ];
  return (
    <ChipCardLayout
      testId="plugin-chip-card"
      kindLabel={t(PLUGIN_CHIP_I18N.CARD_KIND)}
      name={decl?.title ?? reference.title}
      description={decl?.description ?? undefined}
      flags={flags}
      rows={rows}
      status={{
        tone: STATUS_TONE[status],
        text: t(STATUS_TEXT_KEY[status]),
        ...(facts.openTarget && onOpen
          ? { action: { label: t(PLUGIN_CHIP_I18N.CARD_OPEN), onClick: onOpen } }
          : {}),
      }}
    />
  );
}

export interface PluginChipCardProps {
  reference: PluginChipRef;
  threadId: string | null;
  actions: { close: () => void };
}

/** 输入框悬停卡：自己订阅状态与声明；「打开 ›」先收卡再打开。 */
export function PluginChipCard({ reference, threadId, actions }: PluginChipCardProps) {
  const facts = usePluginChipFacts(reference);
  const target = facts.openTarget;
  const onOpen = target
    ? () => {
        actions.close();
        openPluginChip(reference.pluginId, target, threadId);
      }
    : undefined;
  return <PluginChipCardView reference={reference} facts={facts} onOpen={onOpen} />;
}
