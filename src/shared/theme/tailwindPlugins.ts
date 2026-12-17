/**
 * tailwind.config.ts 的插件清单（tailwind.config 在行数基线里，新插件放这里）。
 *
 * `reduce-motion:` 变体（Q-286-4）：系统「减少动态效果」时生效，用户选了「动效：始终开启」
 * （`<html data-motion-forced>`）则不生效。全仓用它代替 Tailwind 内置的减动变体，
 * motionSingleSource.test.ts 拦内置写法。`:where()` 优先级为 0，层叠顺序与内置变体相同。
 */
import containerQueries from "@tailwindcss/container-queries";
import plugin from "tailwindcss/plugin";
import { MOTION_FORCED_ATTR, REDUCED_MOTION_QUERY } from "../ui/motion/constants";

export const REDUCE_MOTION_VARIANT = "reduce-motion";

const reduceMotionVariant = plugin(({ addVariant }) => {
  addVariant(
    REDUCE_MOTION_VARIANT,
    `@media ${REDUCED_MOTION_QUERY} { :where(html:not([${MOTION_FORCED_ATTR}])) & }`,
  );
});

export const TAILWIND_PLUGINS = [containerQueries, reduceMotionVariant];
