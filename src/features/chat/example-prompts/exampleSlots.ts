/**
 * 卡位规则（方案 §2、§4.3）：按「待办 → 插件 → 预置」填，纯函数，不碰 store。
 *
 * - 待办只占第一张：一件是普通待办卡，多件叠成一摞；分屏窄栏里它横跨两列（占两个格子）；
 * - 第一排：插件最多 cols − 1 张，至少留一张应用自己的（待办或预置）；
 * - 插件合计不超过全部卡位的一半（但不少于第一排的份额），单个插件最多 3 张，插件之间轮流取；
 * - 「显示更多示例」关掉时只排一排；窄到一列的那档固定最多 3 张。
 * 上限都按格子数算，横跨两列的待办算两格。
 */
import {
  EXAMPLE_FIRST_ROW_APP_MIN,
  EXAMPLE_PLUGIN_MAX_PER_PLUGIN,
  EXAMPLE_PLUGIN_SHARE_DIVISOR,
  EXAMPLE_TODO_SLOT_ID,
  type ExampleLayout,
} from "./constants";
import { roundRobinPlugins, type PluginCandidate } from "./pluginCards";
import { presetCardId, type ExamplePreset } from "./presets";
import type { TodoCandidate } from "./todoCandidates";

export type ExampleSlot =
  | { kind: "todo"; id: string; todos: readonly TodoCandidate[] }
  | { kind: "plugin"; id: string; plugin: PluginCandidate }
  | { kind: "preset"; id: string; preset: ExamplePreset };

export interface ExampleSlotInput {
  /** 能交给这个对话的待办（已去掉「稍后」的），按快捷面板的顺序。 */
  todos: readonly TodoCandidate[];
  plugins: readonly PluginCandidate[];
  presets: readonly ExamplePreset[];
  layout: ExampleLayout;
  showMore: boolean;
  /** 用户藏掉的卡片 id。 */
  hidden: ReadonlySet<string>;
}

/** 这一档、这个开关下最多几个格子。 */
export function exampleCardLimit(layout: ExampleLayout, showMore: boolean): number {
  return layout.foldable && !showMore ? layout.cols : layout.maxCards;
}

/** 一张卡占几个格子。 */
export function slotCells(slot: ExampleSlot, layout: ExampleLayout): number {
  return slot.kind === "todo" ? layout.todoSpan : 1;
}

/** 从头取卡，直到放不下 `cells` 个格子。 */
function takeCells(slots: readonly ExampleSlot[], cells: number, layout: ExampleLayout) {
  const taken: ExampleSlot[] = [];
  let used = 0;
  for (const slot of slots) {
    const size = slotCells(slot, layout);
    if (used + size > cells) break;
    taken.push(slot);
    used += size;
  }
  return taken;
}

export function buildExampleSlots(input: ExampleSlotInput): ExampleSlot[] {
  const { layout, hidden } = input;
  const limit = exampleCardLimit(layout, input.showMore);
  const firstRowPluginCap = Math.max(0, layout.cols - EXAMPLE_FIRST_ROW_APP_MIN);
  const pluginCap = Math.max(firstRowPluginCap, Math.floor(limit / EXAMPLE_PLUGIN_SHARE_DIVISOR));

  const plugins: ExampleSlot[] = roundRobinPlugins(
    input.plugins.filter((plugin) => !hidden.has(plugin.id)),
    pluginCap,
    EXAMPLE_PLUGIN_MAX_PER_PLUGIN,
  ).map((plugin) => ({ kind: "plugin", id: plugin.id, plugin }));
  const presets: ExampleSlot[] = input.presets
    .map((preset) => ({ kind: "preset" as const, id: presetCardId(preset.id), preset }))
    .filter((slot) => !hidden.has(slot.id));

  const firstRow: ExampleSlot[] = [];
  let used = 0;
  const place = (slot: ExampleSlot) => {
    firstRow.push(slot);
    used += slotCells(slot, layout);
  };
  if (input.todos.length > 0) {
    place({ kind: "todo", id: EXAMPLE_TODO_SLOT_ID, todos: input.todos });
  }
  let firstRowPlugins = 0;
  while (used < layout.cols && firstRowPlugins < firstRowPluginCap && plugins.length) {
    place(plugins.shift() as ExampleSlot);
    firstRowPlugins += 1;
  }
  while (used < layout.cols && presets.length) place(presets.shift() as ExampleSlot);
  // 应用自己的卡用完了，第一排剩下的位置才让给插件。
  while (used < layout.cols && plugins.length) place(plugins.shift() as ExampleSlot);

  return takeCells([...firstRow, ...plugins, ...presets], limit, layout);
}

/** 第一排和其余几排（按格子数切，横跨两列的待办算两格）。 */
export function splitFirstRow(
  slots: readonly ExampleSlot[],
  layout: ExampleLayout,
): { firstRow: ExampleSlot[]; rest: ExampleSlot[] } {
  const firstRow = takeCells(slots, layout.cols, layout);
  return { firstRow, rest: slots.slice(firstRow.length) };
}
