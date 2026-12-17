import { describe, expect, it } from "vitest";

import { EYE_PARTS, MOUTH_PARTS } from "./roleFaceParts";
import { ROLE_EYES, ROLE_MOUTHS } from "./roleAppearance";
import { DEFAULT_STUDIO_THEME, resolveStudioTheme, type StudioThemePatch } from "./studioTheme";

describe("studioTheme", () => {
  it("用户主题只改写给出的字段，其余沿用默认", () => {
    const theme = resolveStudioTheme({
      id: "night",
      face: { ink: "#000000" },
      office: { colors: { floor: "#223344" }, outlineWidth: 4 },
    });
    expect(theme.id).toBe("night");
    expect(theme.face.ink).toBe("#000000");
    expect(theme.face.white).toBe(DEFAULT_STUDIO_THEME.face.white);
    expect(theme.office.colors.floor).toBe("#223344");
    expect(theme.office.colors.desk).toBe(DEFAULT_STUDIO_THEME.office.colors.desk);
    expect(theme.office.outlineWidth).toBe(4);
  });

  it("类型不对的值和不认识的字段被丢掉", () => {
    const patch = {
      face: { lineWidth: "thick", unknown: 1 },
      office: { colors: { floor: 42 }, outlineWidth: "2" },
    } as unknown as StudioThemePatch;
    const theme = resolveStudioTheme(patch);
    expect(theme.face).toEqual(DEFAULT_STUDIO_THEME.face);
    expect(theme.office).toEqual(DEFAULT_STUDIO_THEME.office);
  });

  it("可选的眼睛和嘴巴就是五官数据里的部件", () => {
    expect(ROLE_EYES).toEqual(Object.keys(EYE_PARTS));
    expect(ROLE_MOUTHS).toEqual(Object.keys(MOUTH_PARTS));
    expect(ROLE_EYES[0]).toBe("closed");
  });
});
