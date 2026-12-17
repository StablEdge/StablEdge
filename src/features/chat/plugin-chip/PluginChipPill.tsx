import { useLayoutEffect, useRef } from "react";
import type { PluginChipRef } from "../../../entities/chat";
import { ChatChip } from "../chips/ChatChip";
import { PLUGIN_CHIP_KIND, PLUGIN_CHIP_STATE_ATTR } from "./constants";
import { PluginChipCardView } from "./PluginChipCard";
import { openPluginChip, usePluginChipFacts } from "./pluginChipFacts";
import { fillPluginChip, pluginChipClass } from "./pluginChipElement";

export interface PluginChipPillProps {
  reference: PluginChipRef;
  /** 气泡所在对话（打开工作区时锚定）；缺省按当前对话。 */
  threadId?: string | null;
}

/**
 * 已发气泡里的插件包裹（照 `PackPill`）：与输入框包裹画同一套 DOM（`fillPluginChip`），按「当前」
 * 插件状态画。悬停卡与输入框共用 `PluginChipCardView`；双击按声明的 `open` 打开，`none`、
 * 插件停用或卸载时不动。
 */
export function PluginChipPill({ reference, threadId = null }: PluginChipPillProps) {
  const { pluginId, label } = reference;
  const facts = usePluginChipFacts(reference);
  const { status, verified, openTarget } = facts;
  const bodyRef = useRef<HTMLSpanElement>(null);
  const iconDataUrl = facts.decl?.iconDataUrl ?? null;

  useLayoutEffect(() => {
    if (bodyRef.current) {
      fillPluginChip(bodyRef.current, { pluginId, label, iconDataUrl, verified }, status);
    }
  }, [pluginId, label, iconDataUrl, verified, status]);

  const handleOpen = openTarget ? () => openPluginChip(pluginId, openTarget, threadId) : undefined;

  return (
    <ChatChip
      kind={PLUGIN_CHIP_KIND}
      className={pluginChipClass(status)}
      attrs={{ [PLUGIN_CHIP_STATE_ATTR]: status }}
      onOpen={handleOpen}
      renderCard={(actions) => (
        <PluginChipCardView
          reference={reference}
          facts={facts}
          onOpen={handleOpen ? actions.open : undefined}
        />
      )}
    >
      <span ref={bodyRef} className="contents" />
    </ChatChip>
  );
}
