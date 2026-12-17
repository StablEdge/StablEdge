/**
 * 示例卡上的「查看」按钮（0.4.6）：卡片声明了 `view` 才有。
 *
 * 和「⋯」一样是主按钮的兄弟元素（不能嵌套 `<button>`），绝对定位。位置靠主按钮里一个看不见的
 * 同款占位（{@link PluginCardViewSlot}）定：宽档在底栏动作标签前面，空间不够时先截插件名、
 * 动作标签不截；窄档在「⋯」左边，只显示图标。点它只开关浮层，不触发卡片动作。
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard } from "../../../generated/commands";
import { Eye } from "../../../shared/ui/icons";
import {
  STARTER_VIEW_BUTTON_CLASS,
  STARTER_VIEW_BUTTON_ICON_ONLY_CLASS,
  STARTER_VIEW_BUTTON_ICON_PX,
  STARTER_VIEW_BUTTON_IMG_CLASS,
  STARTER_VIEW_BUTTON_LABEL_CLASS,
  STARTER_VIEW_BUTTON_LABEL_MAX_PX,
  STARTER_VIEW_SLOT_ATTR,
  STARTER_VIEW_SLOT_CLASS,
  STARTER_VIEW_SLOT_INNER_CLASS,
  STARTER_VIEW_SLOT_NARROW_CLASS,
} from "./card-view/starterViewConstants";
import { toggleStarterView, useStarterViewStore } from "./card-view/starterViewStore";
import { PLUGIN_CARD_VIEW_KEY, PLUGIN_CARD_VIEW_TEST_ID } from "./pluginCardConstants";

const LABEL_STYLE: CSSProperties = { maxWidth: STARTER_VIEW_BUTTON_LABEL_MAX_PX };
const HIDDEN_STYLE: CSSProperties = { visibility: "hidden" };

interface ViewProps {
  card: PluginStarterCard;
  narrow: boolean;
}

export interface PluginCardViewButtonProps extends ViewProps {
  /** 卡位 id：单例浮层据此判断「打开的是不是我」。 */
  id: string;
}

/** 插件没给 label 时用宿主文案。 */
function useViewLabel(card: PluginStarterCard): string {
  const { t } = useTranslation("chat");
  return card.view?.label ?? t(PLUGIN_CARD_VIEW_KEY);
}

function ViewIcon({ iconUrl }: { iconUrl: string | null }) {
  if (!iconUrl) return <Eye size={STARTER_VIEW_BUTTON_ICON_PX} aria-hidden />;
  return (
    <img
      src={iconUrl}
      alt=""
      aria-hidden
      width={STARTER_VIEW_BUTTON_ICON_PX}
      height={STARTER_VIEW_BUTTON_ICON_PX}
      className={STARTER_VIEW_BUTTON_IMG_CLASS}
    />
  );
}

/** 按钮与占位共用的内容：图标，宽档另加文案（最多占 88px，超出省略）。 */
function ViewContent({ card, narrow, label }: ViewProps & { label: string }) {
  return (
    <>
      <ViewIcon iconUrl={card.view?.iconUrl ?? null} />
      {!narrow && (
        <span className={STARTER_VIEW_BUTTON_LABEL_CLASS} style={LABEL_STYLE}>
          {label}
        </span>
      )}
    </>
  );
}

/** 主按钮里给查看按钮占位：看不见、高度为 0，只占宽度。没有 view 时不渲染。 */
export function PluginCardViewSlot({ card, narrow }: ViewProps) {
  const label = useViewLabel(card);
  if (!card.view) return null;
  const marker = { [STARTER_VIEW_SLOT_ATTR]: "" };
  if (narrow) {
    return (
      <span aria-hidden {...marker} className={STARTER_VIEW_SLOT_NARROW_CLASS}>
        <ViewContent card={card} narrow label={label} />
      </span>
    );
  }
  return (
    <span aria-hidden className={STARTER_VIEW_SLOT_CLASS}>
      <span {...marker} className={STARTER_VIEW_SLOT_INNER_CLASS}>
        <ViewContent card={card} narrow={false} label={label} />
      </span>
    </span>
  );
}

interface SlotPosition {
  left: number;
  top: number;
}

/** 量占位相对卡片外壳的位置（占位高度为 0，top 即底栏的中线）；卡片尺寸变了重量。 */
function useSlotPosition(
  buttonRef: RefObject<HTMLButtonElement | null>,
  layoutKey: string,
): SlotPosition | null {
  const [position, setPosition] = useState<SlotPosition | null>(null);
  useLayoutEffect(() => {
    const shell = buttonRef.current?.parentElement;
    if (!shell) return;
    const measure = () => {
      const slot = shell.querySelector<HTMLElement>(`[${STARTER_VIEW_SLOT_ATTR}]`);
      if (!slot) return;
      const shellRect = shell.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      const left = slotRect.left - shellRect.left - shell.clientLeft;
      const top = slotRect.top - shellRect.top - shell.clientTop;
      setPosition((prev) => (prev?.left === left && prev.top === top ? prev : { left, top }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [buttonRef, layoutKey]);
  return position;
}

export function PluginCardViewButton({ id, card, narrow }: PluginCardViewButtonProps) {
  const label = useViewLabel(card);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const open = useStarterViewStore((state) => state.active?.slotId === id);
  const { t } = useTranslation("chat");
  // 外壳尺寸不变时占位也可能移动（换语言后动作标签变宽、插件名变了），这些都要重量。
  // 语言用宿主缺省文案代表（换语言它就变），不读 i18n 对象：测试里的 react-i18next 替身只给 t。
  const hostLabel = t(PLUGIN_CARD_VIEW_KEY);
  const layoutKey = [narrow, label, hostLabel, card.action, card.pluginName].join("\n");
  const position = useSlotPosition(buttonRef, layoutKey);
  if (!card.view) return null;

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    // 只开关浮层：不让点击冒到卡片上触发填入 / 发送 / 调用 / 放入。
    event.stopPropagation();
    const trigger = event.currentTarget;
    const anchor = trigger.parentElement;
    if (!anchor) return;
    toggleStarterView({ slotId: id, card, anchor, trigger });
  };
  return (
    <button
      ref={buttonRef}
      type="button"
      className={narrow ? STARTER_VIEW_BUTTON_ICON_ONLY_CLASS : STARTER_VIEW_BUTTON_CLASS}
      style={position ? { left: position.left, top: position.top } : HIDDEN_STYLE}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-testid={PLUGIN_CARD_VIEW_TEST_ID}
      onClick={onClick}
    >
      <ViewContent card={card} narrow={narrow} label={label} />
    </button>
  );
}
