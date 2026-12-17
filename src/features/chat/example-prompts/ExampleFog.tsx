import type { Ref } from "react";
import { ChevronDown } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  EXAMPLE_FOG_CLASS,
  EXAMPLE_MORE_PILL_KEY,
  EXAMPLE_PILL_CLASS,
  EXAMPLE_PILL_ICON_SIZE,
} from "./constants";

const FOG_LAYERS = [
  "sd-example-fog-layer sd-example-fog-b1",
  "sd-example-fog-layer sd-example-fog-b2",
  "sd-example-fog-layer sd-example-fog-b3",
  "sd-example-fog-layer sd-example-fog-tint",
] as const;

export interface ExampleFogProps {
  ref?: Ref<HTMLDivElement>;
  /** 盖住的高度（px）：行距 + 露出的那一截。 */
  heightPx: number;
  /** 被盖住的卡片数，显示在胶囊上。 */
  hiddenCount: number;
  /** 展开过程中胶囊不可点。 */
  interactive: boolean;
  /** 收起时从 0 淡入，免得首帧闪一下全不透明。 */
  fadingIn: boolean;
  onReveal: () => void;
}

/** 第一排下面的渐进模糊和「还有 N 张 ⌄」；不透明度由 useExampleReveal 按帧改。 */
export function ExampleFog({
  ref,
  heightPx,
  hiddenCount,
  interactive,
  fadingIn,
  onReveal,
}: ExampleFogProps) {
  const { t } = useTranslation("chat");
  return (
    <div
      ref={ref}
      className={EXAMPLE_FOG_CLASS}
      style={{ height: heightPx, opacity: fadingIn ? 0 : 1 }}
    >
      {FOG_LAYERS.map((layer) => (
        <div key={layer} aria-hidden="true" className={layer} />
      ))}
      {interactive && (
        <button
          type="button"
          className={EXAMPLE_PILL_CLASS}
          onClick={onReveal}
          data-testid="example-more-pill"
        >
          <span>{t(EXAMPLE_MORE_PILL_KEY, { count: hiddenCount })}</span>
          <ChevronDown size={EXAMPLE_PILL_ICON_SIZE} />
        </button>
      )}
    </div>
  );
}
