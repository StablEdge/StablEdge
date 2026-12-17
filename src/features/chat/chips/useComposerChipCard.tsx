/**
 * 输入框里技能 / 能力 / 插件包裹的悬停卡（事件委托，不给每个包裹挂监听）：和气泡里的 `ChatChip`
 * 共用同一个状态机（`useChipHoverCard`）、同一个浮层和同一套卡片内容。
 *
 * - 指针停在包裹上 300ms 弹卡，单击包裹立即弹出并钉住；
 * - 能力卡按输入框当前档位判断本地能力（模式拦截时写原因并给「切到 Agent ›」）；
 * - 卡里的「在能力页查看 ›」等同双击。
 */
import { type MouseEvent, type ReactNode, type RefObject } from "react";
import { SKILL_ATTR } from "../../../components/Chat/chatInput";
import { CAPABILITY_CHIP_KIND } from "../capability-mention/ref/capabilityChip";
import { parseCapabilityRef } from "../capability-mention/ref/capabilityRef";
import { CAPABILITY_REF_DATA_ATTR } from "../capability-mention/ref/constants";
import { threadIdOfNode } from "../composerInsert";
import { PLUGIN_CHIP_DATA_ATTR, PLUGIN_CHIP_KIND } from "../plugin-chip/constants";
import { PluginChipCard } from "../plugin-chip/PluginChipCard";
import { parsePluginChipRef } from "../plugin-chip/pluginChipRef";
import { ChatChipCardPopover } from "./ChatChipCardPopover";
import { ComposerCapabilityCard } from "./ComposerCapabilityCard";
import { openSkillChip } from "./chatChipOpeners";
import { SkillChipCard } from "./SkillChipCard";
import { useChipHoverCard } from "./useChipHoverCard";

const CARD_CHIP_SELECTOR = `[${SKILL_ATTR}], [${CAPABILITY_REF_DATA_ATTR}], [${PLUGIN_CHIP_DATA_ATTR}]`;

/** 事件目标所在的、带悬停卡的输入框包裹；不在 `root` 里时为 null。 */
export function composerCardChipOf(
  target: EventTarget | null,
  root: HTMLElement | null,
): HTMLElement | null {
  const element =
    target instanceof Element ? target : ((target as Node | null)?.parentElement ?? null);
  const chip = element?.closest<HTMLElement>(CARD_CHIP_SELECTOR) ?? null;
  return chip && root?.contains(chip) ? chip : null;
}

export interface ComposerChipCard {
  onMouseOver: (event: MouseEvent<HTMLElement>) => void;
  onMouseOut: (event: MouseEvent<HTMLElement>) => void;
  /** 单击：命中带卡的包裹时钉住卡片，返回是否命中。 */
  pinFromClick: (event: MouseEvent<HTMLElement>) => boolean;
  close: () => void;
  popover: ReactNode;
}

export function useComposerChipCard(editableRef: RefObject<HTMLElement | null>): ComposerChipCard {
  const card = useChipHoverCard();
  const anchorRef = card.anchor
    ? parseCapabilityRef(card.anchor.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "")
    : null;
  // 浮层上的包裹标记（只用来让事件忽略它）；收起动画期间按技能算。
  const kind = card.anchor?.hasAttribute(PLUGIN_CHIP_DATA_ATTR)
    ? PLUGIN_CHIP_KIND
    : anchorRef
      ? CAPABILITY_CHIP_KIND[anchorRef.kind]
      : "skill";

  const renderBody = (chip: HTMLElement): ReactNode => {
    const name = chip.getAttribute(SKILL_ATTR);
    if (name) {
      return (
        <SkillChipCard
          name={name}
          actions={{
            close: card.close,
            open: () => {
              card.close();
              openSkillChip(name);
            },
          }}
        />
      );
    }
    const pluginChip = parsePluginChipRef(chip.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "");
    if (pluginChip) {
      return (
        <PluginChipCard
          reference={pluginChip}
          threadId={threadIdOfNode(chip)}
          actions={{ close: card.close }}
        />
      );
    }
    const ref = parseCapabilityRef(chip.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "");
    if (!ref) return null;
    return (
      <ComposerCapabilityCard
        reference={ref}
        editable={editableRef.current}
        actions={{ close: card.close, open: card.close }}
      />
    );
  };

  return {
    onMouseOver: (event) => {
      const chip = composerCardChipOf(event.target, editableRef.current);
      if (chip) card.hoverEnter(chip);
    },
    onMouseOut: (event) => {
      const chip = composerCardChipOf(event.target, editableRef.current);
      if (!chip || (event.relatedTarget instanceof Node && chip.contains(event.relatedTarget))) {
        return;
      }
      card.hoverLeave();
    },
    pinFromClick: (event) => {
      const chip = composerCardChipOf(event.target, editableRef.current);
      if (chip) card.pin(chip);
      return chip !== null;
    },
    close: card.close,
    popover: (
      <ChatChipCardPopover card={card} kind={kind}>
        {renderBody}
      </ChatChipCardPopover>
    ),
  };
}
