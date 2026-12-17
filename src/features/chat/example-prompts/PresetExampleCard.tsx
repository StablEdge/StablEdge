import { EyeOff } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { MoreMenu } from "../../../shared/ui/MoreMenu";
import {
  EXAMPLE_CARD_BUTTON_CLASS,
  EXAMPLE_CARD_BUTTON_NARROW_CLASS,
  EXAMPLE_CARD_ICON_CLASS,
  EXAMPLE_CARD_ICON_SIZE,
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
import { presetBodyKey, presetLabelKey, type ExamplePreset } from "./presets";

const MENU_ITEM_ICON_SIZE = 14;
const MENU_ITEM_HIDE_ID = "hide";

export interface PresetExampleCardProps {
  id: string;
  preset: ExamplePreset;
  /** 一列的窄档：一张卡一行，图标在前。 */
  narrow: boolean;
  /** 文案里的插值（「继续完善「{{name}}」」）。 */
  vars: Record<string, string>;
  onPick: (text: string) => void;
  onHide: (id: string) => void;
}

/** 闲时预置卡：点了只把话填进输入框；右上角「⋯」里可以藏掉这张。 */
export function PresetExampleCard({
  id,
  preset,
  narrow,
  vars,
  onPick,
  onHide,
}: PresetExampleCardProps) {
  const { t } = useTranslation("chat");
  const label = t(presetLabelKey(preset.id), vars);
  const Icon = preset.icon;
  const icon = <Icon size={EXAMPLE_CARD_ICON_SIZE} className={EXAMPLE_CARD_ICON_CLASS} />;

  return (
    <div
      {...{ [EXAMPLE_CARD_KEY_ATTR]: id }}
      className={narrow ? EXAMPLE_CARD_SHELL_NARROW_CLASS : EXAMPLE_CARD_SHELL_CLASS}
    >
      <button
        type="button"
        className={narrow ? EXAMPLE_CARD_BUTTON_NARROW_CLASS : EXAMPLE_CARD_BUTTON_CLASS}
        onClick={() => onPick(t(presetBodyKey(preset.id), vars))}
      >
        {narrow && icon}
        <span className={narrow ? EXAMPLE_CARD_TEXT_NARROW_CLASS : EXAMPLE_CARD_TEXT_CLASS}>
          {label}
        </span>
        {!narrow && icon}
      </button>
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
          ]}
        />
      </div>
    </div>
  );
}
