import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { subscribeWindowFocus } from "../../platform/windowFocus";

const ORB_HOVER_PLAYBACK_RATES: Readonly<Record<string, number>> = {
  "sd-siri-orb-spin": 7.5 / 4.5,
  "sd-siri-orb-spin-reverse": 11 / 6.5,
};

function setOrbPlaybackRate(root: HTMLElement, boosted: boolean): void {
  if (typeof root.getAnimations !== "function") return;
  for (const animation of root.getAnimations({ subtree: true })) {
    const name = (animation as Animation & { animationName?: string }).animationName;
    const rate = boosted && name ? (ORB_HOVER_PLAYBACK_RATES[name] ?? 1) : 1;
    // 与直接改 animation-duration 不同，updatePlaybackRate 会保留当前时间轴位置，
    // 因而悬停时只是从当前帧连续加速，不会跳回动画开头。
    animation.updatePlaybackRate(rate);
  }
}

/** `enabled` 时跟踪所在原生窗口是否聚焦；未启用恒为 `true`。 */
function useWindowFocused(enabled: boolean): boolean {
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void subscribeWindowFocus((next) => {
      if (!disposed) setFocused(next);
    }).then((fn) => {
      if (disposed) fn();
      else unsubscribe = fn;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [enabled]);
  return !enabled || focused;
}

/**
 * 岛的视觉本体：中空的暗色球体 + 流动的等离子光环。
 *
 * - `__void`：深色半透明内腔，中心最暗、边缘泛紫；
 * - `__mesh`：贴在球面上的点阵纹理，中心稀疏、贴近光环处密集；
 * - `__rim-a/__rim-b`：两条反向旋转、边缘轻微形变的锥形渐变光环，形成明暗不均的“电浆”边；
 * - `__glint`：独立慢速旋转的高光弧，模拟顶部那道亮边。
 *
 * 外圈的呼吸光晕（原 `__halo`）用户 12-09 定了去掉：面积大、带模糊，去掉后球照旧在动。
 *
 * `pauseWhenBlurred`：主窗口里的球体常驻可见，窗口失焦时暂停循环动画（悬停仍播放），
 * 避免后台挂着也按刷新率持续合成。岛窗口本身就是常驻浮球，不传。
 */
export function AssistantOrbVisual({ pauseWhenBlurred = false }: { pauseWhenBlurred?: boolean }) {
  const visualRef = useRef<HTMLSpanElement>(null);
  const windowFocused = useWindowFocused(pauseWhenBlurred);

  return (
    <span
      ref={visualRef}
      className="sd-siri-orb__visual"
      data-orb-paused={windowFocused ? undefined : "true"}
      onMouseEnter={() => {
        if (visualRef.current) setOrbPlaybackRate(visualRef.current, true);
      }}
      onMouseLeave={() => {
        if (visualRef.current) setOrbPlaybackRate(visualRef.current, false);
      }}
    >
      <span className="sd-siri-orb__core" aria-hidden="true">
        <span className="sd-siri-orb__void" />
        <span className="sd-siri-orb__mesh" />
        <span className="sd-siri-orb__rim sd-siri-orb__rim-a" />
        <span className="sd-siri-orb__rim sd-siri-orb__rim-b" />
        <span className="sd-siri-orb__glint" />
        <span className="sd-siri-orb__shine" />
      </span>
    </span>
  );
}

/** 标题栏 Siri 风格入口：中空紫光球体，名称「岛」。 */
export function AssistantOrbButton({ onActivate }: { onActivate: () => void }) {
  const { t } = useTranslation("shell");
  const label = t("titlebar.island");

  return (
    <button
      type="button"
      data-window-control="true"
      className="sd-siri-orb"
      title={label}
      aria-label={label}
      onClick={onActivate}
    >
      <AssistantOrbVisual pauseWhenBlurred />
    </button>
  );
}
