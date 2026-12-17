import {
  AppWindow,
  CalendarClock,
  Library,
  MessageSquare,
  PanelTop,
  Sparkles,
  type LucideIcon,
} from "../../shared/ui/icons";
import { HoverTip } from "../../shared/ui/overlay/HoverTip";
import type { PluginAbilityLine } from "./pluginDetailModel";

/** 与「允许插件操作这台电脑」授权弹窗里的图标同一尺寸、同一描边（默认描边）。 */
const ABILITY_ICON_SIZE = 16;

const ABILITY_ICON: Record<PluginAbilityLine["id"], LucideIcon> = {
  skills: Sparkles,
  knowledge: Library,
  workspace: PanelTop,
  "launch-window": AppWindow,
  "starter-cards": MessageSquare,
  background: CalendarClock,
};

/**
 * 插件详情头部右侧的能力图标：一排线性图标，悬停显示原句（应用统一的轻提示，不用原生 title），
 * 原句同时是 aria-label。
 * 能力最多 5 项，一行最多放 3 个，所以最多两行。没有能力时不渲染。
 */
export function PluginAbilityIcons({
  abilities,
  label,
  testId,
  className,
}: {
  abilities: readonly PluginAbilityLine[];
  /** 整排的无障碍名称（「能做什么」）。 */
  label: string;
  /** 整排的 data-testid；每个图标是 `<testId>-<能力 id>`。 */
  testId: string;
  className?: string;
}) {
  if (abilities.length === 0) return null;
  return (
    <ul
      aria-label={label}
      data-testid={testId}
      className={`flex flex-wrap gap-1 ${className ?? ""}`}
    >
      {abilities.map((line) => {
        const Icon = ABILITY_ICON[line.id];
        return (
          <HoverTip key={line.id} label={line.text}>
            {({ ref, getReferenceProps, tipHandlers }) => (
              <li
                {...getReferenceProps(tipHandlers)}
                ref={ref}
                role="img"
                tabIndex={0}
                aria-label={line.text}
                data-testid={`${testId}-${line.id}`}
                className="flex h-7 w-7 cursor-help items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <Icon size={ABILITY_ICON_SIZE} aria-hidden />
              </li>
            )}
          </HoverTip>
        );
      })}
    </ul>
  );
}
