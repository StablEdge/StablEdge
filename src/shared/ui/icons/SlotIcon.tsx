import { forwardRef, type ForwardedRef } from "react";
import { ICON_SIZE_TIER } from "./constants";
import { useThemeIcon } from "./iconRegistry";
import { ICON_SLOT_DEFAULTS, type IconSlot } from "./iconSlots";
import { lucideBaseOf, renderThemedIcon, type ThemedIconProps } from "./themedIcon";
// 登记表求值后 lucideBaseOf 才查得到默认图标；这里只要它的副作用。
import "./registered";

export type SlotIconProps = ThemedIconProps & {
  /** 图标位，取自 ICON_SLOT；主题按 `icons.bySlot[slot]` 换，没给时回退到默认图标的 byName。 */
  slot: IconSlot;
};

function SlotIconRender({ slot, ...props }: SlotIconProps, ref: ForwardedRef<SVGSVGElement>) {
  const spec = ICON_SLOT_DEFAULTS[slot];
  const source = useThemeIcon(spec.icon, slot);
  const base = lucideBaseOf(spec.icon);
  if (base === undefined) return null;
  const sized = props.size === undefined ? { ...props, size: ICON_SIZE_TIER[spec.size] } : props;
  return renderThemedIcon(base, spec.icon, source, sized, ref, spec.colored);
}

/**
 * 界面骨架上的图标位。主题没换这个位、也没换它默认图标的名字时，渲染默认 lucide 图标，
 * 与直接写 `<Settings />` 完全一样（不多包 DOM）。没传 size 时按图标位的尺寸档。
 */
export const SlotIcon = forwardRef<SVGSVGElement, SlotIconProps>(SlotIconRender);
SlotIcon.displayName = "SlotIcon";
