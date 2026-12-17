/**
 * 输入框里能力包裹的悬停卡内容：按输入框当前档位判断本地能力（模式拦截时写原因并给
 * 「切到 Agent ›」，档位本身不给本地能力时写出模式名），「在能力页查看 ›」等同双击。
 * 插件卡的「接入方式」按输入框所属对话看。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { CapabilityRef } from "../../../entities/chat";
import { CapabilityChipCard } from "../capability-mention/chip/CapabilityChipCard";
import {
  ensureCapabilitySnapshot,
  useCapabilityLookup,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { capabilityStatusOf } from "../capability-mention/chip/capabilityStatus";
import { composerCapabilityEntry } from "../capability-mention/composer/composerCapabilityRegistry";
import { CAPABILITY_REASON } from "../capability-mention/ref/constants";
import type { ChatChipCardActions } from "./ChatChip";
import { openCapabilityRef } from "./chatChipOpeners";

export function ComposerCapabilityCard({
  reference,
  editable,
  actions,
}: {
  reference: CapabilityRef;
  editable: HTMLElement | null;
  actions: ChatChipCardActions;
}) {
  const { t } = useTranslation("chat");
  const lookup = useCapabilityLookup();
  useEffect(() => {
    void ensureCapabilitySnapshot();
  }, []);
  const entry = composerCapabilityEntry(editable);
  const status = capabilityStatusOf(reference, lookup, entry?.localAllowed ?? null);
  const missing = status.reason === CAPABILITY_REASON.REMOVED;
  return (
    <CapabilityChipCard
      reference={reference}
      status={status}
      lookup={lookup}
      actions={{
        close: actions.close,
        open: () => {
          actions.close();
          openCapabilityRef(reference, missing);
        },
      }}
      onSwitchToAgent={entry?.switchToAgent}
      modeLabel={entry?.modeLabelKey ? t(entry.modeLabelKey) : undefined}
      threadKey={entry?.threadKey}
    />
  );
}
