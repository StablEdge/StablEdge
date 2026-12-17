/**
 * 滑块开关的尺寸：md 用于设置页的行尾，sm 用于弹出菜单里的整行开关，
 * xs 用于卡片底栏的弱化小开关（「不自动过期」，不抢主按钮）。
 */
export type SwitchSize = "md" | "sm" | "xs";

/**
 * 设计尺寸，单位是 viewBox 单位（等于 16px/rem 时的 CSS 像素）。外框按 rem 跟随全局字号。
 *
 * 轨道和滑块画在同一个 SVG 里：两个盒子各自对齐像素时，根字号 15px 换算出的小数偏移再加上
 * 125% / 150% 缩放，滑块会上下差出整整 1 个设备像素、贴住描边（用户 12-01 反馈）。
 * SVG 里按几何画、整体抗锯齿，四边边距只差抗锯齿噪声。
 */
interface SwitchGeometry {
  width: number;
  height: number;
  knob: number;
}
const SWITCH_GEOMETRY: Record<SwitchSize, SwitchGeometry> = {
  md: { width: 44, height: 24, knob: 20 },
  sm: { width: 36, height: 20, knob: 16 },
  xs: { width: 24, height: 14, knob: 10 },
};
const DESIGN_PX_PER_REM = 16;
const TRACK_STROKE = 1;
const ANIMATED_CLASS = "transition-[fill,stroke,transform] duration-200 ease-out";
/**
 * 开启态蓝色实心轨道 + 白色滑块；关闭态空心轨道，只有一圈 strong 描边，滑块用最弱文字色（0092）。
 * 开启态描边同底色，实心底色本身就是轮廓。
 */
export const SWITCH_TRACK_ON_CLASS = "fill-switch-on stroke-switch-on";
export const SWITCH_TRACK_OFF_CLASS = "fill-transparent stroke-line-strong";
const KNOB_ON_COLOR_CLASS = "fill-on-accent";
const KNOB_OFF_CLASS = "fill-fg-subtle";

const toRem = (units: number) => `${units / DESIGN_PX_PER_REM}rem`;

export interface SwitchTrackProps {
  checked: boolean;
  size?: SwitchSize;
  /** 设置页一次切很多项，保持瞬时切换；菜单里只有两项，给一点滑动动画。 */
  animated?: boolean;
}

/**
 * 纯展示的开关轨道。整行都可点的场景（菜单项）由外层 `role="switch"` 按钮承载语义，
 * 这里只画轨道和滑块，避免按钮套按钮。
 */
export function SwitchTrack({ checked, size = "md", animated = false }: SwitchTrackProps) {
  const motion = animated ? ANIMATED_CLASS : "transition-none";
  const { width, height, knob } = SWITCH_GEOMETRY[size];
  const gap = (height - knob) / 2;
  const shift = checked ? width - knob - 2 * gap : 0;
  return (
    // overflow-visible：外框对齐像素后会把小数位置上的内容裁掉一边，又变成不对称。
    <svg
      aria-hidden
      viewBox={`0 0 ${width} ${height}`}
      className="block shrink-0 overflow-visible"
      style={{ width: toRem(width), height: toRem(height) }}
    >
      <rect
        x={TRACK_STROKE / 2}
        y={TRACK_STROKE / 2}
        width={width - TRACK_STROKE}
        height={height - TRACK_STROKE}
        rx={(height - TRACK_STROKE) / 2}
        strokeWidth={TRACK_STROKE}
        className={`${motion} ${checked ? SWITCH_TRACK_ON_CLASS : SWITCH_TRACK_OFF_CLASS}`}
      />
      <circle
        cx={gap + knob / 2}
        cy={height / 2}
        r={knob / 2}
        className={`${motion} ${checked ? KNOB_ON_COLOR_CLASS : KNOB_OFF_CLASS}`}
        style={{ transform: `translateX(${shift}px)` }}
      />
    </svg>
  );
}

export interface SwitchProps extends SwitchTrackProps {
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}

export function Switch({ checked, onChange, disabled, ariaLabel, size, animated }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="shrink-0 rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-strong disabled:cursor-not-allowed disabled:opacity-50"
    >
      <SwitchTrack checked={checked} size={size} animated={animated} />
    </button>
  );
}
