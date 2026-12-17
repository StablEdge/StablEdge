import { describe, expect, it } from "vitest";
import { cliTool } from "./__fixtures__/cliFixtures";
import {
  EMPTY_CLI_FORM,
  formFromTool,
  formToInput,
  formToPatch,
  hasFormIssues,
  isValidCliName,
  isValidEnvName,
  splitEnvNames,
  validateCliForm,
} from "./cliForm";
import { canToggleCliTool, isCliToolAvailable } from "./cliAvailability";

describe("cliForm", () => {
  it("成功：合规名称与变量名通过校验", () => {
    for (const name of ["gh", "git", "aws2", "kubectl.exe", "my_tool-1", "A".repeat(64)]) {
      expect(isValidCliName(name)).toBe(true);
    }
    for (const name of ["GH_TOKEN", "_X", "AWS_SECRET_ACCESS_KEY", "A1"]) {
      expect(isValidEnvName(name)).toBe(true);
    }
    const issues = validateCliForm({ ...EMPTY_CLI_FORM, name: "gh", secretEnvNames: "GH_TOKEN" });
    expect(hasFormIssues(issues)).toBe(false);
  });

  it("失败：名称反例全部拒绝", () => {
    for (const name of ["", "-gh", ".gh", "_gh", "g h", "gh/x", "中文", "A".repeat(65)]) {
      expect(isValidCliName(name)).toBe(false);
    }
    expect(validateCliForm({ ...EMPTY_CLI_FORM, name: "-bad" }).nameInvalid).toBe(true);
  });

  it("失败：变量名反例原样列出，合规的不列", () => {
    for (const name of ["gh_token", "1ABC", "A-B", "A.B", "Ä"]) {
      expect(isValidEnvName(name)).toBe(false);
    }
    const issues = validateCliForm({
      ...EMPTY_CLI_FORM,
      name: "gh",
      secretEnvNames: "GH_TOKEN, gh_token\n1ABC",
    });
    expect(issues.badEnvNames).toEqual(["gh_token", "1ABC"]);
    expect(hasFormIssues(issues)).toBe(true);
  });

  it("边界：变量名按换行 / 空白 / 逗号拆分，去空去重保持顺序", () => {
    expect(splitEnvNames(" A , B\n\nA  C,")).toEqual(["A", "B", "C"]);
    expect(splitEnvNames("   ")).toEqual([]);
  });

  it("边界：路径留空提交 null，名称和说明去掉首尾空白；本机路径时不带 npx 字段", () => {
    const form = {
      ...EMPTY_CLI_FORM,
      name: " gh ",
      path: "  ",
      summary: " 说明 ",
      secretEnvNames: "GH_TOKEN",
    };
    expect(formToInput(form)).toEqual({
      name: "gh",
      path: null,
      npxSpec: null,
      npxIgnoreScripts: null,
      summary: "说明",
      secretEnvNames: ["GH_TOKEN"],
    });
    expect(formToPatch({ ...form, path: "C:\\gh.exe" })).toEqual({
      path: "C:\\gh.exe",
      npxSpec: null,
      npxIgnoreScripts: null,
      summary: "说明",
      secretEnvNames: ["GH_TOKEN"],
    });
  });

  it("编辑回填：路径为 null 时为空串，变量名逐行，来源为本机路径", () => {
    const form = formFromTool(cliTool({ path: null, secretEnvNames: ["A", "B"] }));
    expect(form).toEqual({
      ...EMPTY_CLI_FORM,
      name: "gh",
      summary: "GitHub 命令行",
      secretEnvNames: "A\nB",
    });
  });
});

describe("cliAvailability", () => {
  it("只有已启用且（已安装或按需下载）才算可用", () => {
    expect(isCliToolAvailable(cliTool())).toBe(true);
    expect(isCliToolAvailable(cliTool({ status: "on_demand" }))).toBe(true);
    expect(isCliToolAvailable(cliTool({ status: "on_demand", enabled: false }))).toBe(false);
    expect(isCliToolAvailable(cliTool({ enabled: false }))).toBe(false);
    expect(isCliToolAvailable(cliTool({ status: "not_found" }))).toBe(false);
    expect(isCliToolAvailable(cliTool({ status: "error" }))).toBe(false);
  });

  it("未安装的条目不能打开，但已启用的随时能关", () => {
    expect(canToggleCliTool(cliTool({ enabled: false }))).toBe(true);
    expect(canToggleCliTool(cliTool({ enabled: false, status: "not_found" }))).toBe(false);
    expect(canToggleCliTool(cliTool({ enabled: true, status: "not_found" }))).toBe(true);
    expect(canToggleCliTool(cliTool({ enabled: false, status: "on_demand" }))).toBe(true);
    expect(canToggleCliTool(cliTool({ enabled: false, status: "error" }))).toBe(false);
  });
});
