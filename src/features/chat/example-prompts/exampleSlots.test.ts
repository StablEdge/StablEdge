import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import { EXAMPLE_LAYOUTS } from "./constants";
import {
  buildExampleSlots,
  exampleCardLimit,
  splitFirstRow,
  type ExampleSlotInput,
} from "./exampleSlots";
import { pluginCandidate as plugin } from "./pluginCardTestFixtures";
import { EXAMPLE_PRESETS, presetCardId } from "./presets";
import type { TodoCandidate } from "./todoCandidates";

const todo = (n: number): TodoCandidate => ({
  id: `todo:declined:${n}`,
  kind: "declined",
  accept: "direct",
  issue: { id: String(n) } as IssueRecord,
});

const input = (over: Partial<ExampleSlotInput> = {}): ExampleSlotInput => ({
  todos: [],
  plugins: [],
  presets: EXAMPLE_PRESETS,
  layout: EXAMPLE_LAYOUTS.regular,
  showMore: true,
  hidden: new Set(),
  ...over,
});

const ids = (slots: { id: string }[]) => slots.map((slot) => slot.id);
const kinds = (slots: { kind: string }[]) => slots.map((slot) => slot.kind);

describe("buildExampleSlots", () => {
  it("只有预置时按声明顺序排满", () => {
    const slots = buildExampleSlots(input());

    expect(ids(slots)).toEqual(EXAMPLE_PRESETS.map((preset) => presetCardId(preset.id)));
  });

  it("第一排插件最多 cols − 1 张；插件之间轮流取，单个插件最多 3 张", () => {
    const plugins = [...[1, 2, 3, 4, 5].map((n) => plugin("a", n)), plugin("b", 1), plugin("b", 2)];
    const slots = buildExampleSlots(input({ plugins }));
    const { firstRow, rest } = splitFirstRow(slots, EXAMPLE_LAYOUTS.regular);

    expect(kinds(firstRow)).toEqual(["plugin", "plugin", "plugin", "preset"]);
    expect(ids(firstRow).slice(0, 3)).toEqual(["plugin:a:1", "plugin:b:1", "plugin:a:2"]);
    expect(ids(rest).slice(0, 2)).toEqual(["plugin:b:2", "plugin:a:3"]);
    expect(ids(slots)).not.toContain("plugin:a:4");
    expect(slots).toHaveLength(4 + 2 + EXAMPLE_PRESETS.length - 1);
  });

  it("插件合计不超过全部卡位的一半", () => {
    const plugins = ["a", "b", "c", "d"].flatMap((id) => [1, 2, 3].map((n) => plugin(id, n)));
    const slots = buildExampleSlots(input({ plugins }));

    expect(slots.filter((slot) => slot.kind === "plugin")).toHaveLength(
      EXAMPLE_LAYOUTS.regular.maxCards / 2,
    );
    expect(slots).toHaveLength(EXAMPLE_LAYOUTS.regular.maxCards);
  });

  it("待办固定第一张，后面跟最多 cols − 1 张插件", () => {
    const plugins = [plugin("a", 1), plugin("b", 1), plugin("c", 1), plugin("d", 1)];
    const slots = buildExampleSlots(input({ todos: [todo(1), todo(2)], plugins }));

    expect(kinds(slots.slice(0, 4))).toEqual(["todo", "plugin", "plugin", "plugin"]);
    expect(slots[4]?.id).toBe("plugin:d:1");
    expect(slots.filter((slot) => slot.kind === "todo")).toHaveLength(1);
  });

  it("分屏窄栏里待办横跨两列：第一排只有它，总数按格子算", () => {
    const layout = EXAMPLE_LAYOUTS.compact;
    const slots = buildExampleSlots(input({ todos: [todo(1)], layout }));
    const { firstRow, rest } = splitFirstRow(slots, layout);

    expect(kinds(firstRow)).toEqual(["todo"]);
    expect(rest).toHaveLength(layout.maxCards - layout.todoSpan);
    expect(kinds(rest)).not.toContain("todo");
  });

  it("关掉「显示更多示例」只排一排", () => {
    expect(exampleCardLimit(EXAMPLE_LAYOUTS.regular, false)).toBe(EXAMPLE_LAYOUTS.regular.cols);
    expect(buildExampleSlots(input({ showMore: false }))).toHaveLength(
      EXAMPLE_LAYOUTS.regular.cols,
    );
  });

  it("分屏窄栏最多 8 张；一列的窄档固定最多 3 张，不受开关影响", () => {
    expect(buildExampleSlots(input({ layout: EXAMPLE_LAYOUTS.compact }))).toHaveLength(
      EXAMPLE_PRESETS.length,
    );
    expect(buildExampleSlots(input({ layout: EXAMPLE_LAYOUTS.narrow }))).toHaveLength(3);
    expect(
      buildExampleSlots(input({ layout: EXAMPLE_LAYOUTS.narrow, showMore: false })),
    ).toHaveLength(3);
  });

  it("藏掉的卡片不出现，后面的补上来", () => {
    const hiddenId = presetCardId(EXAMPLE_PRESETS[0].id);
    const slots = buildExampleSlots(
      input({ hidden: new Set([hiddenId, "plugin:a:1"]), plugins: [plugin("a", 1)] }),
    );

    expect(ids(slots)).not.toContain(hiddenId);
    expect(ids(slots)).not.toContain("plugin:a:1");
    expect(slots[0]?.id).toBe(presetCardId(EXAMPLE_PRESETS[1].id));
  });

  it("应用自己的卡用完了，第一排剩下的位置才让给插件", () => {
    const plugins = [...[1, 2, 3].map((n) => plugin("a", n)), plugin("b", 1)];
    const slots = buildExampleSlots(input({ presets: [], plugins }));

    expect(ids(slots)).toEqual(["plugin:a:1", "plugin:b:1", "plugin:a:2", "plugin:a:3"]);
  });
});
