import { describe, expect, it } from "vitest";

import {
  colorById,
  defaultAppearance,
  randomAppearance,
  ROLE_COLORS,
  ROLE_EYES,
  ROLE_MOUTHS,
  ROLE_PRESET_IDS,
  ROLE_PRESETS,
  ROLE_SHAPES,
  shapeById,
} from "./roleAppearance";

describe("roleAppearance", () => {
  it("官方预设只用目录里存在的部件", () => {
    const shapes = ROLE_SHAPES.map((shape) => shape.id);
    const colors = ROLE_COLORS.map((color) => color.id);
    for (const id of ROLE_PRESET_IDS) {
      const look = ROLE_PRESETS[id];
      expect(shapes).toContain(look.shape);
      expect(colors).toContain(look.color);
      expect(ROLE_EYES).toContain(look.eyes);
      expect(ROLE_MOUTHS).toContain(look.mouth);
    }
  });

  it("部件 id 不重复", () => {
    const ids = [
      ROLE_SHAPES.map((s) => s.id),
      ROLE_COLORS.map((c) => c.id),
      ROLE_EYES,
      ROLE_MOUTHS,
    ];
    for (const list of ids) expect(new Set(list).size).toBe(list.length);
  });

  it("同一个角色 id 总是分到同一个默认外观", () => {
    expect(defaultAppearance("role-1")).toEqual(defaultAppearance("role-1"));
    expect(Object.values(ROLE_PRESETS)).toContainEqual(defaultAppearance("role-1"));
  });

  it("随机外观从各部件目录里取", () => {
    expect(randomAppearance(() => 0)).toEqual({
      shape: ROLE_SHAPES[0].id,
      color: ROLE_COLORS[0].id,
      eyes: ROLE_EYES[0],
      mouth: ROLE_MOUTHS[0],
    });
    const last = randomAppearance(() => 0.999);
    expect(last.shape).toBe(ROLE_SHAPES.at(-1)?.id);
    expect(last.mouth).toBe(ROLE_MOUTHS.at(-1));
  });

  it("不认识的部件回落到第一项", () => {
    expect(shapeById("unknown")).toBe(ROLE_SHAPES[0]);
    expect(colorById("unknown")).toBe(ROLE_COLORS[0].value);
  });
});
