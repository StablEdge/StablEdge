import {
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ChatChipCardPopover } from "./ChatChipCardPopover";
import {
  CHAT_CHIP_ATTR,
  CHAT_CHIP_DESELECT_KEY,
  CHAT_CHIP_OPEN_KEY,
  CHAT_CHIP_SELECTED_ATTR,
  CHAT_CHIP_SELECTED_CLASS,
  preventDoublePressSelect,
  type ChatChipKind,
} from "./chatChipMarker";
import { useChipHoverCard } from "./useChipHoverCard";

export interface ChatChipCardActions {
  /** 收起悬停卡。 */
  close: () => void;
  /** 等同双击：收起卡片并打开包裹。 */
  open: () => void;
}

export interface ChatChipProps {
  kind: ChatChipKind;
  /** 双击或选中后按 Enter 时调用；不传时双击不做事（如 @ 提及）。参数是包裹根元素。 */
  onOpen?: (chip: HTMLElement) => void;
  /** 悬停卡（技能 / 插件 / MCP / CLI）：停留 300ms 弹出，单击选中时立即弹出。 */
  renderCard?: (actions: ChatChipCardActions) => ReactNode;
  /** 原有的悬停提示；有 onOpen 时后面追加一行「双击打开」。 */
  title?: string;
  ariaLabel?: string;
  className: string;
  style?: CSSProperties;
  /** 附加的 data-* 属性（如媒体右键菜单要的 `mediaDataAttrs`）。 */
  attrs?: Record<string, string>;
  children: ReactNode;
}

/**
 * 对话包裹的共用外壳：单击只选中（截断冒泡，绝不触发气泡的撤回 / 编辑），
 * 可聚焦、聚焦即选中，点别处或按 Esc 取消；双击或 Enter 才打开。带悬停卡时指针停留即弹卡。
 */
export function ChatChip({
  kind,
  onOpen,
  renderCard,
  title,
  ariaLabel,
  className,
  style,
  attrs,
  children,
}: ChatChipProps) {
  const { t } = useTranslation("chat");
  const [chip, setChip] = useState<HTMLSpanElement | null>(null);
  const [selected, setSelected] = useState(false);
  const card = useChipHoverCard();
  const hint = onOpen ? t("chip.doubleClickToOpen") : "";
  // 有悬停卡时名字与提示都在卡里，不再叠一层原生 tooltip。
  const tooltip = renderCard ? undefined : [title, hint].filter(Boolean).join("\n") || undefined;

  const open = (element: HTMLElement) => {
    card.close();
    onOpen?.(element);
  };
  const handleClick = (event: MouseEvent<HTMLSpanElement>) => {
    event.stopPropagation();
    event.currentTarget.focus();
    if (renderCard) card.pin(event.currentTarget);
  };
  // 不打开时不截断，外层（如排队预览行的双击编辑）照旧生效。
  const handleDoubleClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (!onOpen) return;
    event.stopPropagation();
    open(event.currentTarget);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === CHAT_CHIP_DESELECT_KEY) {
      event.currentTarget.blur();
      return;
    }
    if (event.key !== CHAT_CHIP_OPEN_KEY || !onOpen) return;
    event.preventDefault();
    event.stopPropagation();
    open(event.currentTarget);
  };

  const chipNode = (
    <span
      ref={setChip}
      {...attrs}
      {...{ [CHAT_CHIP_ATTR]: kind }}
      {...(selected ? { [CHAT_CHIP_SELECTED_ATTR]: "" } : null)}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      title={tooltip}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onMouseEnter={renderCard ? (event) => card.hoverEnter(event.currentTarget) : undefined}
      onMouseLeave={renderCard ? card.hoverLeave : undefined}
      onMouseDown={preventDoublePressSelect}
      onKeyDown={handleKeyDown}
      onFocus={() => setSelected(true)}
      onBlur={() => setSelected(false)}
      className={`${className} ${selected ? CHAT_CHIP_SELECTED_CLASS : ""}`}
      style={style}
    >
      {children}
    </span>
  );
  if (!renderCard) return chipNode;
  return (
    <>
      {chipNode}
      <ChatChipCardPopover card={card} kind={kind}>
        {() =>
          renderCard({
            close: card.close,
            open: () => {
              if (chip) open(chip);
            },
          })
        }
      </ChatChipCardPopover>
    </>
  );
}
