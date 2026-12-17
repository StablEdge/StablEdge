import { describe, expect, it } from "vitest";
import { USAGE_INTRO_STEP_DEFS } from "./constants";
import { introDemoPanes } from "./demoPanes";

const indexOf = (id: string) => USAGE_INTRO_STEP_DEFS.findIndex((step) => step.id === id);

describe("introDemoPanes", () => {
  it("欢迎卡和打开前的步骤只有对话区（新版默认布局）", () => {
    expect(introDemoPanes("welcome", 0)).toEqual({ file: false, editor: false });
    expect(introDemoPanes("tour", indexOf("composer"))).toEqual({ file: false, editor: false });
  });

  it("走到「打开」那一步起展开，往回翻又收起", () => {
    expect(introDemoPanes("tour", indexOf("file"))).toEqual({ file: true, editor: false });
    expect(introDemoPanes("tour", indexOf("editor"))).toEqual({ file: true, editor: true });
    expect(introDemoPanes("tour", USAGE_INTRO_STEP_DEFS.length - 1)).toEqual({
      file: true,
      editor: true,
    });
    expect(introDemoPanes("tour", indexOf("file") - 1)).toEqual({ file: false, editor: false });
  });

  it("引导打开的两步都带真实入口锚点，且排在对话和输入框之后", () => {
    for (const id of ["file", "editor"]) {
      const step = USAGE_INTRO_STEP_DEFS[indexOf(id)];
      expect("entryTarget" in step && step.entryTarget).toBeTruthy();
      expect(indexOf(id)).toBeGreaterThan(indexOf("composer"));
    }
  });
});
