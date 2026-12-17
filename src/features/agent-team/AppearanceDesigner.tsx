import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Shuffle } from "../../shared/ui/icons";
import { TEAM_ICON_SIZE, TEAM_SECONDARY_BUTTON_CLASS } from "./constants";
import { LIMB_POSE } from "./limbPoses";
import {
  randomAppearance,
  ROLE_COLORS,
  ROLE_EYES,
  ROLE_MOUTHS,
  ROLE_PRESET_IDS,
  ROLE_PRESETS,
  ROLE_SHAPES,
  sameAppearance,
  type RoleAppearance,
} from "./roleAppearance";
import { RoleFace } from "./RoleFace";
import { ROLE_MOODS } from "./roleMood";

const TABS = ["presets", "shape", "color", "eyes", "mouth"] as const;
type DesignerTab = (typeof TABS)[number];

const OPTION_CLASS =
  "flex aspect-square items-center justify-center rounded-lg border p-1.5 transition-colors";

function optionClass(selected: boolean): string {
  return `${OPTION_CLASS} ${
    selected ? "border-brand-500 bg-brand-500/5" : "border-line hover:bg-surface-hover"
  }`;
}

interface DesignerOption {
  key: string;
  label: string;
  selected: boolean;
  preview: RoleAppearance | { swatch: string };
  apply: () => RoleAppearance;
}

/** 角色外观设计器：官方预设一键套用，也可以逐项换形状、颜色、眼睛和嘴巴。 */
export function AppearanceDesigner({
  value,
  name,
  onChange,
}: {
  value: RoleAppearance;
  name: string;
  onChange: (appearance: RoleAppearance) => void;
}) {
  const { t } = useTranslation("pages");
  const [tab, setTab] = useState<DesignerTab>("presets");
  const part = (index: number) =>
    t("agentTeam.look.option", { part: t(`agentTeam.look.tab.${tab}`), index: index + 1 });

  const optionsByTab: Record<DesignerTab, DesignerOption[]> = {
    presets: ROLE_PRESET_IDS.map((id) => ({
      key: id,
      label: t(`agentTeam.look.preset.${id}`),
      selected: sameAppearance(ROLE_PRESETS[id], value),
      preview: ROLE_PRESETS[id],
      apply: () => ROLE_PRESETS[id],
    })),
    shape: ROLE_SHAPES.map((shape, index) => ({
      key: shape.id,
      label: part(index),
      selected: value.shape === shape.id,
      preview: { ...value, shape: shape.id },
      apply: () => ({ ...value, shape: shape.id }),
    })),
    color: ROLE_COLORS.map((color, index) => ({
      key: color.id,
      label: part(index),
      selected: value.color === color.id,
      preview: { swatch: color.value },
      apply: () => ({ ...value, color: color.id }),
    })),
    eyes: ROLE_EYES.map((eyes, index) => ({
      key: eyes,
      label: part(index),
      selected: value.eyes === eyes,
      preview: { ...value, eyes },
      apply: () => ({ ...value, eyes }),
    })),
    mouth: ROLE_MOUTHS.map((mouth, index) => ({
      key: mouth,
      label: part(index),
      selected: value.mouth === mouth,
      preview: { ...value, mouth },
      apply: () => ({ ...value, mouth }),
    })),
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-4">
        <div className="flex shrink-0 flex-col items-center gap-2">
          <div className="flex h-28 w-28 items-center justify-center rounded-xl border border-line bg-surface-hover">
            <RoleFace
              appearance={value}
              label={name}
              pose={LIMB_POSE.STAND}
              className="h-20 w-20"
            />
          </div>
          <button
            type="button"
            onClick={() => onChange(randomAppearance())}
            className={TEAM_SECONDARY_BUTTON_CLASS}
          >
            <Shuffle size={TEAM_ICON_SIZE} />
            {t("agentTeam.look.shuffle")}
          </button>
        </div>
        <div className="min-w-0 flex-1 @container">
          <div role="tablist" className="mb-2 flex flex-wrap gap-1">
            {TABS.map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={tab === item}
                onClick={() => setTab(item)}
                className={`rounded-md px-2.5 py-1 text-caption transition-colors ${
                  tab === item
                    ? "bg-surface-active font-medium text-fg"
                    : "text-fg-muted hover:text-fg"
                }`}
              >
                {t(`agentTeam.look.tab.${item}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="grid grid-cols-6 gap-1.5 @lg:grid-cols-8">
            {optionsByTab[tab].map((option) => (
              <button
                key={option.key}
                type="button"
                title={option.label}
                aria-label={option.label}
                aria-pressed={option.selected}
                onClick={() => onChange(option.apply())}
                className={optionClass(option.selected)}
              >
                {"swatch" in option.preview ? (
                  <svg viewBox="0 0 20 20" aria-hidden className="h-6 w-6">
                    <circle cx={10} cy={10} r={9} fill={option.preview.swatch} />
                  </svg>
                ) : (
                  <RoleFace appearance={option.preview} className="h-full w-full" />
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
      <MoodStrip value={value} />
    </div>
  );
}

/** 同一个外观在各个工作状态下的表情包，设计时就能看到干活的样子。 */
function MoodStrip({ value }: { value: RoleAppearance }) {
  const { t } = useTranslation("pages");
  return (
    <div className="rounded-xl border border-line bg-surface-hover px-3 pb-2 pt-2.5">
      <p className="mb-2 text-micro font-medium text-fg-subtle">{t("agentTeam.look.moods")}</p>
      <ul className="grid grid-cols-6 gap-2">
        {ROLE_MOODS.map((mood) => (
          <li key={mood} className="flex flex-col items-center gap-1.5">
            <RoleFace
              appearance={value}
              mood={mood}
              animated
              className="h-10 w-10 overflow-visible"
            />
            <span className="text-micro text-fg-muted">{t(`agentTeam.mood.${mood}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
