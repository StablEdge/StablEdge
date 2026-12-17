import { describe, expect, it } from "vitest";
import { cliTool, npxTool } from "./__fixtures__/cliFixtures";
import { isNpxCliTool } from "./cliAvailability";
import {
  EMPTY_CLI_FORM,
  formFromTool,
  formToInput,
  formToPatch,
  hasFormIssues,
  isValidNpxSpec,
  validateCliForm,
} from "./cliForm";
import { CLI_SOURCE_KIND } from "./constants";

const NPX_FORM = {
  ...EMPTY_CLI_FORM,
  name: "inspector",
  sourceKind: CLI_SOURCE_KIND.NPX,
  npxSpec: "@modelcontextprotocol/inspector@0.14.0",
};

describe("npxSpec 校验（W4a 契约 §2.1）", () => {
  it("正例：包名@精确版本，可带 @scope/ 与 -pre 后缀", () => {
    for (const spec of [
      "cowsay@1.6.0",
      "@modelcontextprotocol/inspector@0.14.0",
      "@scope/tool@1.2.3-beta.1",
      "my.tool_x-1@10.0.0",
      "a@0.0.0",
      "tool@1.2.3-rc-1.2",
    ]) {
      expect(isValidNpxSpec(spec), spec).toBe(true);
    }
  });

  it("反例：标签、范围、通配、远程地址、路径、空白、shell 元字符、大写一律拒绝", () => {
    for (const spec of [
      "",
      "cowsay",
      "cowsay@",
      "cowsay@latest",
      "cowsay@^1.2.3",
      "cowsay@~1.2.3",
      "cowsay@*",
      "cowsay@1.x",
      "cowsay@1.2",
      "cowsay@1.2.x",
      "cowsay@>=1.2.3",
      "cowsay@1.2.3 - 2.0.0",
      "cowsay@1.2.3 || 2.0.0",
      "cowsay@01.2.3",
      "git+https://github.com/a/b.git",
      "cowsay@git+https://github.com/a/b.git",
      "https://example.com/pkg.tgz",
      "http://example.com/pkg.tgz",
      "file:../pkg",
      "cowsay@file:../pkg",
      "./pkg@1.2.3",
      "../pkg@1.2.3",
      "C:\\pkg@1.2.3",
      "/usr/lib/pkg@1.2.3",
      " cowsay@1.2.3",
      "cowsay@1.2.3 ",
      "cow say@1.2.3",
      "cowsay@1.2.3\n",
      "cowsay@1.2.3;rm -rf /",
      "cowsay@1.2.3&&calc",
      "cowsay@1.2.3|calc",
      "cowsay@1.2.3>out",
      "cowsay@1.2.3<in",
      "cowsay@1.2.3$HOME",
      "cowsay@1.2.3`id`",
      "cowsay@1.2.3'",
      'cowsay@1.2.3"',
      "cowsay@1.2.3$(id)",
      "CowSay@1.2.3",
      "@Scope/tool@1.2.3",
      "@scope@1.2.3",
      "@scope/@1.2.3",
      ".hidden@1.2.3",
      "_under@1.2.3",
    ]) {
      expect(isValidNpxSpec(spec), JSON.stringify(spec)).toBe(false);
    }
  });

  it("表单：只在来源为 npx 时校验 npxSpec", () => {
    expect(validateCliForm({ ...NPX_FORM, npxSpec: "cowsay@latest" }).npxSpecInvalid).toBe(true);
    expect(hasFormIssues(validateCliForm({ ...NPX_FORM, npxSpec: "cowsay@latest" }))).toBe(true);
    expect(hasFormIssues(validateCliForm(NPX_FORM))).toBe(false);
    const pathForm = { ...NPX_FORM, sourceKind: CLI_SOURCE_KIND.PATH, npxSpec: "bad" };
    expect(validateCliForm(pathForm).npxSpecInvalid).toBe(false);
  });
});

describe("npx 表单与提交", () => {
  it("npx 时不提交 path（与手填路径互斥），开关默认关 → npxIgnoreScripts=true", () => {
    expect(EMPTY_CLI_FORM.runInstallScripts).toBe(false);
    const input = formToInput({ ...NPX_FORM, path: "C:\\should-not-send.exe" });
    expect(input).toEqual({
      name: "inspector",
      path: null,
      npxSpec: "@modelcontextprotocol/inspector@0.14.0",
      npxIgnoreScripts: true,
      summary: "",
      secretEnvNames: [],
    });
    expect(formToPatch({ ...NPX_FORM, runInstallScripts: true })).toMatchObject({
      path: null,
      npxSpec: "@modelcontextprotocol/inspector@0.14.0",
      npxIgnoreScripts: false,
    });
  });

  it("formToPatch（npx 条目）：只带 npxSpec / npxIgnoreScripts，path 为 null，残留路径不提交", () => {
    const form = formFromTool(npxTool({ summary: " 说明 ", secretEnvNames: ["NPM_TOKEN"] }));
    expect(formToPatch({ ...form, path: "C:\\leftover.exe" })).toEqual({
      path: null,
      npxSpec: "@modelcontextprotocol/inspector@0.14.0",
      npxIgnoreScripts: true,
      summary: "说明",
      secretEnvNames: ["NPM_TOKEN"],
    });
  });

  it("formToPatch（本机路径条目）：只带 path，npx 字段为 null 表示不改，残留 npx 输入不提交", () => {
    const form = formFromTool(cliTool());
    expect(formToPatch({ ...form, npxSpec: "cowsay@1.6.0", runInstallScripts: true })).toEqual({
      path: "C:\\Program Files\\GitHub CLI\\gh.exe",
      npxSpec: null,
      npxIgnoreScripts: null,
      summary: "GitHub 命令行",
      secretEnvNames: ["GH_TOKEN"],
    });
  });

  it("formToPatch（本机路径条目）：路径框清空后提交空串，表示清空、回到按名字在 PATH 里找", () => {
    const form = formFromTool(cliTool());
    expect(formToPatch({ ...form, path: "" }).path).toBe("");
    expect(formToPatch({ ...form, path: "   " }).path).toBe("");
  });

  it("formToPatch（本机路径条目）：路径框有值时提交 trim 后的值", () => {
    const form = formFromTool(cliTool());
    expect(formToPatch({ ...form, path: "  D:\\tools\\gh.exe \n" }).path).toBe("D:\\tools\\gh.exe");
  });

  it("编辑回填：npx 条目来源为 npx，不回填宿主填的 npx 路径，开关按 npxIgnoreScripts 取反", () => {
    const form = formFromTool(npxTool({ npxIgnoreScripts: false }));
    expect(form.sourceKind).toBe(CLI_SOURCE_KIND.NPX);
    expect(form.path).toBe("");
    expect(form.npxSpec).toBe("@modelcontextprotocol/inspector@0.14.0");
    expect(form.runInstallScripts).toBe(true);
    expect(formFromTool(npxTool()).runInstallScripts).toBe(false);
  });

  it("isNpxCliTool：有非空 npxSpec 才算", () => {
    expect(isNpxCliTool(npxTool())).toBe(true);
    expect(isNpxCliTool({ npxSpec: null })).toBe(false);
    expect(isNpxCliTool({ npxSpec: "" })).toBe(false);
    expect(isNpxCliTool({})).toBe(false);
  });
});
