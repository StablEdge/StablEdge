/**
 * 折纸燕子标志：平时黑白灰（随主题），鼠标放上去从左往右一列一列柔和地扫成 D 版三色蓝，
 * 移开后用同一套列延迟从左往右变回去。标题栏（20px、留边画布）与新建对话页
 * （64px、不留边画布）共用这一份实现，只有画布不同（见「落地说明-折纸悬停变蓝」第 3 节）。
 *
 * 为什么全程不会出线框：
 * - 只有一层图形。每一格只画一次，不叠「蓝色盖在灰色上」的第二层，过渡靠每条路径自己的
 *   `fill` 从灰插值到蓝（视觉上等同于蓝层按不透明度盖上去），所以不存在下层从边缘漏出来的发丝线。
 * - 不画描边：没有 stroke，也不靠描边补缝。
 * - `shape-rendering="crispEdges"`：关掉抗锯齿后每个设备像素按像素中心只归一条路径，
 *   相邻路径共用同一条整数格线，125% / 150% 这类分数缩放下也是同一套取整，既不留缝也不半透明，
 *   像素永远是不透明的某一种颜色。
 * - svg `overflow: visible`：图标落在半个设备像素上时，画布的裁剪边会把最外一列削成一条
 *   半透明细边（不留边的大燕子在 125% 下量到过），不裁剪就没有这条边。
 * - 不加 outline、box-shadow、filter、底板，悬停不放大不位移；transition 只作用在 fill 上。
 * - 节奏放在 CSS：`transition-[fill]` + `ease-out`，列延迟写在每条路径的内联 transition-delay 上；
 *   `reduce-motion:transition-none` 时悬停直接换色。
 *
 * `variant="entry"`（新建对话页大燕子，落地说明 6.3）：基础颜色就是蓝，黑白灰只出现在动画里。
 * 出现时停 200ms 黑白灰，再每列 200ms、每列晚 35ms 淡成蓝（关键帧 sd-fold-enter，fill-mode backwards）；
 * 鼠标移入重播每列 320ms（前 120ms 退回黑白灰，后 200ms 变回蓝，关键帧 sd-fold-replay-a / b）。
 * 仍然只有一层、只动 fill，不过渡；关键帧在 index.css，时长和延迟写在每条路径的内联样式上。
 * 「减少动画」时 `reduce-motion:animate-none`，直接是蓝色。切主题只改动画里用到的黑白灰，不会再扫一遍。
 *
 * 当前账号的主题带了 `brand.logo` 时整个换成主题标志（同尺寸、同热区，不做扫色动效）。
 */
import type { CSSProperties } from "react";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import {
  FOLD_BLUE_COLORS,
  FOLD_ENTRY_WAIT_MS,
  FOLD_REPLAY_DURATION_MS,
  FOLD_REST_COLORS,
  FOLD_SWEEP_DURATION_MS,
  FOLD_SWEEP_STEP_MS,
  FOLD_VARIANT,
  type FoldVariant,
  type FoldViewBox,
} from "./foldSwallowConstants";
import { BrandLogoImage } from "./BrandLogoImage";
import { useBrandLogoUrl } from "./brandLogo";
import { FOLD_PATHS, type FoldColumnPath } from "./foldSwallowPaths";
import { useFoldReplay, type FoldRun } from "./useFoldReplay";

/** 外层热区的 group 名，路径的悬停色挂在它的 :hover 上。 */
export const FOLD_HOVER_GROUP_CLASS = "group/fold";

/**
 * 每条路径共用的类：平时取 `--sd-fold-rest`，热区悬停取 `--sd-fold-hover`；
 * 只过渡 fill，缓动 ease-out；系统「减少动画」时不过渡，直接换色。
 */
export const FOLD_PATH_CLASS =
  "fill-[var(--sd-fold-rest)] group-hover/fold:fill-[var(--sd-fold-hover)] transition-[fill] ease-[cubic-bezier(0,0,0.58,1)] reduce-motion:transition-none";

/**
 * ENTRY 变体每条路径共用的类：基础色是蓝（`--sd-fold-hover`），不过渡，动画缓动 ease-out；
 * 减少动画时整个 animation 置为 none（变体类排在任意属性类后面，盖得住下面的动画名）。
 */
export const FOLD_ENTRY_PATH_CLASS =
  "fill-[var(--sd-fold-hover)] [animation-timing-function:cubic-bezier(0,0,0.58,1)] reduce-motion:animate-none";

/** 进入：从黑白灰淡到蓝，backwards 让等待和列延迟期间显示黑白灰。 */
export const FOLD_ENTER_ANIMATION_CLASS =
  "[animation-name:sd-fold-enter] [animation-fill-mode:backwards]";

/** 重播 a / b：关键帧内容相同，只为换名字让动画重新开始。 */
export const FOLD_REPLAY_A_CLASS = "[animation-name:sd-fold-replay-a]";
export const FOLD_REPLAY_B_CLASS = "[animation-name:sd-fold-replay-b]";

const RUN_ANIMATION_CLASS: Record<FoldRun, string> = {
  enter: FOLD_ENTER_ANIMATION_CLASS,
  a: FOLD_REPLAY_A_CLASS,
  b: FOLD_REPLAY_B_CLASS,
};

type FoldPathStyle = CSSProperties & Record<"--sd-fold-rest" | "--sd-fold-hover", string>;

function colorVars(path: FoldColumnPath, isDark: boolean): FoldPathStyle {
  return {
    "--sd-fold-rest": FOLD_REST_COLORS[isDark ? "dark" : "light"][path.part],
    "--sd-fold-hover": FOLD_BLUE_COLORS[path.part],
  };
}

function pathStyle(path: FoldColumnPath, isDark: boolean): FoldPathStyle {
  return {
    ...colorVars(path, isDark),
    transitionDuration: `${FOLD_SWEEP_DURATION_MS}ms`,
    transitionDelay: `${path.column * FOLD_SWEEP_STEP_MS}ms`,
  };
}

function entryPathStyle(path: FoldColumnPath, isDark: boolean, run: FoldRun): FoldPathStyle {
  const columnDelay = path.column * FOLD_SWEEP_STEP_MS;
  return {
    ...colorVars(path, isDark),
    animationDuration: `${run === "enter" ? FOLD_SWEEP_DURATION_MS : FOLD_REPLAY_DURATION_MS}ms`,
    animationDelay: `${run === "enter" ? FOLD_ENTRY_WAIT_MS + columnDelay : columnDelay}ms`,
  };
}

export function FoldSwallowMark({
  size,
  viewBox,
  hitSlop = 0,
  className,
  label,
  variant = FOLD_VARIANT.HOVER_SWEEP,
}: {
  /** 标志边长（像素）。 */
  size: number;
  /** 画布：`FOLD_VIEWBOX.PADDED`（四周留一格）或 `FOLD_VIEWBOX.TIGHT`（不留边）。 */
  viewBox: FoldViewBox;
  /** 悬停热区向四周多出的像素；用负外边距抵消，不改变布局占位。 */
  hitSlop?: number;
  className?: string;
  /** 传了就作为带名字的图片暴露给读屏；不传按装饰处理。 */
  label?: string;
  /** 动效：默认悬停扫色（标题栏）；`FOLD_VARIANT.ENTRY` 是新建对话页的进入 + 悬停重播。 */
  variant?: FoldVariant;
}) {
  const isDark = useThemeStore(selectIsDark);
  const entry = variant === FOLD_VARIANT.ENTRY;
  const replay = useFoldReplay(entry);
  const logoUrl = useBrandLogoUrl("account");
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  const hitStyle = hitSlop > 0 ? { padding: hitSlop, margin: -hitSlop } : undefined;
  if (logoUrl) {
    return (
      <span
        className={`inline-flex${className ? ` ${className}` : ""}`}
        style={hitStyle}
        data-fold-swallow=""
        data-themed-logo=""
      >
        <BrandLogoImage url={logoUrl} size={size} label={label} />
      </span>
    );
  }
  return (
    <span
      className={`${FOLD_HOVER_GROUP_CLASS} inline-flex${className ? ` ${className}` : ""}`}
      style={hitStyle}
      data-fold-swallow=""
      data-variant={variant}
      ref={replay.hitRef}
      onMouseEnter={entry ? replay.onMouseEnter : undefined}
      data-run={entry && replay.run !== "enter" ? replay.run : undefined}
    >
      <svg
        viewBox={viewBox}
        width={size}
        height={size}
        className="block overflow-visible"
        shapeRendering="crispEdges"
        {...a11y}
      >
        {FOLD_PATHS.map((path) => (
          <path
            key={`${path.column}-${path.part}`}
            className={
              entry
                ? `${FOLD_ENTRY_PATH_CLASS} ${RUN_ANIMATION_CLASS[replay.run]}`
                : FOLD_PATH_CLASS
            }
            style={entry ? entryPathStyle(path, isDark, replay.run) : pathStyle(path, isDark)}
            d={path.d}
            data-part={path.part}
            data-column={path.column}
          />
        ))}
      </svg>
    </span>
  );
}
