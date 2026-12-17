import { ArrowUp, ArrowUpRight, CircleOff, EyeOff, PackagePlus } from "../../../shared/ui/icons";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard, PluginStarterLayerView } from "../../../generated/commands";
import { MoreMenu } from "../../../shared/ui/MoreMenu";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { PluginIcon } from "../../knowledge-plugins/PluginIcon";
import {
  EXAMPLE_CARD_BUTTON_CLASS,
  EXAMPLE_CARD_BUTTON_NARROW_CLASS,
  EXAMPLE_CARD_KEY_ATTR,
  EXAMPLE_CARD_MENU_CLASS,
  EXAMPLE_CARD_MENU_NARROW_CLASS,
  EXAMPLE_CARD_SHELL_CLASS,
  EXAMPLE_CARD_SHELL_NARROW_CLASS,
  EXAMPLE_CARD_TEXT_CLASS,
  EXAMPLE_CARD_TEXT_NARROW_CLASS,
  EXAMPLE_MENU_HIDE_KEY,
  EXAMPLE_MENU_LABEL_KEY,
} from "./constants";
import { clickActionOf } from "./pluginCardActions";
import {
  PLUGIN_CARD_ACTION_ICON_SIZE,
  PLUGIN_CARD_ACTION_PILL_CLASS,
  PLUGIN_CARD_BG_CLIP_CLASS,
  PLUGIN_CARD_BG_LAYER_CLASS,
  PLUGIN_CARD_BG_POSITION,
  PLUGIN_CARD_BG_SHELL_CLASS,
  PLUGIN_CARD_BG_TEXT_CLASS,
  PLUGIN_CARD_FOOTER_CLASS,
  PLUGIN_CARD_HIDE_PLUGIN_KEY,
  PLUGIN_CARD_INSERT_KEY,
  PLUGIN_CARD_INVOKE_KEY,
  PLUGIN_CARD_KIND_CLASS,
  PLUGIN_CARD_NAME_CLASS,
  PLUGIN_CARD_NAME_IN_PILL_CLASS,
  PLUGIN_CARD_PILL_CLASS,
  PLUGIN_CARD_PILL_ICON_PX,
  PLUGIN_CARD_SCRIM_CLASS,
  PLUGIN_CARD_SEND_KEY,
} from "./pluginCardConstants";
import type { PluginCardClickAction } from "./pluginCardChip";
import { PluginCardViewButton, PluginCardViewSlot } from "./PluginCardViewButton";

const MENU_ITEM_ICON_SIZE = 14;
const MENU_ITEM_HIDE_ID = "hide";
const MENU_ITEM_HIDE_PLUGIN_ID = "hide-plugin";
/** 深色主题下插件只给了浅色层：exampleCards.css 据此压暗。 */
const BG_DIMMED_ATTR = "data-dimmed";

export interface PluginExampleCardProps {
  id: string;
  card: PluginStarterCard;
  narrow: boolean;
  onClick: (card: PluginStarterCard) => void;
  onHide: (id: string) => void;
  onHidePlugin: (id: string, pluginId: string) => void;
}

const ACTION_LABEL_KEY: Partial<Record<PluginCardClickAction, string>> = {
  send: PLUGIN_CARD_SEND_KEY,
  invoke: PLUGIN_CARD_INVOKE_KEY,
  insert: PLUGIN_CARD_INSERT_KEY,
};
const ACTION_ICON = { send: ArrowUp, invoke: ArrowUpRight, insert: PackagePlus } as const;

/** 宿主已校验、拼好的一层 → 内联样式（图片是 data URL，渐变是宿主拼的 CSS）。 */
function layerStyle(layer: PluginStarterLayerView, position: string): CSSProperties {
  const backgroundPosition = PLUGIN_CARD_BG_POSITION[position] ?? PLUGIN_CARD_BG_POSITION.center;
  switch (layer.kind) {
    case "image":
      return { backgroundImage: `url(${JSON.stringify(layer.url)})`, backgroundPosition };
    case "gradient":
      return { backgroundImage: layer.css };
    case "color":
      return { backgroundColor: layer.color };
  }
}

/** 插件卡：文字由插件给，颜色、字号、遮罩都由宿主定；右上角「⋯」可藏这张或这个插件的全部。 */
export function PluginExampleCard({
  id,
  card,
  narrow,
  onClick,
  onHide,
  onHidePlugin,
}: PluginExampleCardProps) {
  const { t } = useTranslation("chat");
  const isDark = useThemeStore(selectIsDark);
  // 新对话页总接了发送（ChatExamplePrompts 传 onSend），卡面按能发来标。
  const action = clickActionOf(card, true);
  const actionKey = ACTION_LABEL_KEY[action];
  const actionLabel = actionKey ? t(actionKey) : null;
  const ActionIcon = action === "fill" ? null : ACTION_ICON[action];
  // 一列的窄档只有一行，不画背景。
  const background = narrow ? null : card.background;
  const layer = background ? ((isDark ? background.dark : null) ?? background.light) : null;
  const dimmed = Boolean(background && isDark && !background.dark);
  const icon = (
    <PluginIcon
      pluginId={card.pluginId}
      hasIcon={card.pluginHasIcon}
      sizePx={PLUGIN_CARD_PILL_ICON_PX}
    />
  );

  const shellClass = narrow ? EXAMPLE_CARD_SHELL_NARROW_CLASS : EXAMPLE_CARD_SHELL_CLASS;
  return (
    <div
      {...{ [EXAMPLE_CARD_KEY_ATTR]: id }}
      className={layer ? `${shellClass} ${PLUGIN_CARD_BG_SHELL_CLASS}` : shellClass}
    >
      {layer && background && (
        <span aria-hidden className={PLUGIN_CARD_BG_CLIP_CLASS}>
          <span
            className={PLUGIN_CARD_BG_LAYER_CLASS}
            style={layerStyle(layer, background.position)}
            {...(dimmed ? { [BG_DIMMED_ATTR]: "" } : {})}
          />
          <span className={PLUGIN_CARD_SCRIM_CLASS} />
        </span>
      )}
      <button
        type="button"
        className={narrow ? EXAMPLE_CARD_BUTTON_NARROW_CLASS : EXAMPLE_CARD_BUTTON_CLASS}
        onClick={() => onClick(card)}
      >
        {narrow && icon}
        <span
          className={
            narrow
              ? EXAMPLE_CARD_TEXT_NARROW_CLASS
              : layer
                ? PLUGIN_CARD_BG_TEXT_CLASS
                : EXAMPLE_CARD_TEXT_CLASS
          }
        >
          {card.label}
        </span>
        {narrow && <PluginCardViewSlot card={card} narrow />}
        {!narrow && (
          <span className={PLUGIN_CARD_FOOTER_CLASS}>
            {layer ? (
              <>
                <span className={PLUGIN_CARD_PILL_CLASS}>
                  {icon}
                  <span className={PLUGIN_CARD_NAME_IN_PILL_CLASS}>{card.pluginName}</span>
                </span>
                <PluginCardViewSlot card={card} narrow={false} />
                {ActionIcon && actionLabel && (
                  <span className={PLUGIN_CARD_ACTION_PILL_CLASS} title={actionLabel}>
                    <ActionIcon size={PLUGIN_CARD_ACTION_ICON_SIZE} aria-hidden />
                    <span className="sr-only">{actionLabel}</span>
                  </span>
                )}
              </>
            ) : (
              <>
                {icon}
                <span className={PLUGIN_CARD_NAME_CLASS}>{card.pluginName}</span>
                <PluginCardViewSlot card={card} narrow={false} />
                {ActionIcon && actionLabel && (
                  <span className={PLUGIN_CARD_KIND_CLASS}>
                    <ActionIcon size={PLUGIN_CARD_ACTION_ICON_SIZE} aria-hidden />
                    {actionLabel}
                  </span>
                )}
              </>
            )}
          </span>
        )}
      </button>
      <PluginCardViewButton id={id} card={card} narrow={narrow} />
      <div className={narrow ? EXAMPLE_CARD_MENU_NARROW_CLASS : EXAMPLE_CARD_MENU_CLASS}>
        <MoreMenu
          label={t(EXAMPLE_MENU_LABEL_KEY)}
          appearance="mist"
          items={[
            {
              id: MENU_ITEM_HIDE_ID,
              label: t(EXAMPLE_MENU_HIDE_KEY),
              icon: <EyeOff size={MENU_ITEM_ICON_SIZE} />,
              onSelect: () => onHide(id),
            },
            {
              id: MENU_ITEM_HIDE_PLUGIN_ID,
              label: t(PLUGIN_CARD_HIDE_PLUGIN_KEY, { plugin: card.pluginName }),
              icon: <CircleOff size={MENU_ITEM_ICON_SIZE} />,
              onSelect: () => onHidePlugin(id, card.pluginId),
            },
          ]}
        />
      </div>
    </div>
  );
}
