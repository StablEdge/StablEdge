import { describe, expect, it } from "vitest";
import type { ChatModel } from "../../stores/modelStore";
import { companyForModel } from "./modelSelectorBranding";
import {
  buildCascaderGroups,
  groupNameForModel,
  modelRowNames,
  readableModelName,
} from "./modelCascaderGroups";

function model(key: string, extra: Partial<ChatModel> = {}): ChatModel {
  return { key, label: key, description: "", icon: key, displayName: key, ...extra } as ChatModel;
}

const viaA = { providerId: "p-a", providerName: "服务商甲", host: "a.example.com" };
const viaB = { providerId: "p-b", providerName: "服务商乙", host: "b.example.com" };

describe("选模型下拉的分组（P-015）", () => {
  it("目录带 source 时按「服务商 + 主机名」分组，同名模型在两家下各出现一次；服务商名不同就不显示主机名", () => {
    const groups = buildCascaderGroups(
      [
        model("glm-5.4-2", { source: viaA }),
        model("qwen-plus", { source: viaA }),
        model("glm-5.4", { source: viaB }),
      ],
      "专属",
    );
    expect(groups.map((g) => [g.label, g.host, g.models.map((m) => m.key)])).toEqual([
      ["服务商甲", undefined, ["glm-5.4-2", "qwen-plus"]],
      ["服务商乙", undefined, ["glm-5.4"]],
    ]);
    expect(groups.every((g) => g.bySource)).toBe(true);
    expect(groupNameForModel(model("glm-5.4", { source: viaB }), "专属")).toBe(groups[1].name);
  });

  it("同一服务商名、不同主机名分成两组，两组都显示主机名来区分（P-031）", () => {
    const groups = buildCascaderGroups(
      [
        model("x", { source: { ...viaA, providerId: "p-1" } }),
        model("y", { source: { ...viaA, providerId: "p-2", host: "c.example.com" } }),
        model("z", { source: viaB }),
      ],
      "专属",
    );
    expect(groups.map((g) => [g.label, g.host])).toEqual([
      ["服务商甲", "a.example.com"],
      ["服务商甲", "c.example.com"],
      ["服务商乙", undefined],
    ]);
  });

  it("服务商名按界面语言取（和服务商页同一来源），没有的退回目录名；分组键不变", () => {
    const models = [model("glm-5.4", { source: viaA }), model("qwen-plus", { source: viaB })];
    const groups = buildCascaderGroups(models, "专属", { "p-a": "Z.ai" });
    expect(groups.map((g) => g.label)).toEqual(["Z.ai", "服务商乙"]);
    expect(groups[0].name).toBe(buildCascaderGroups(models, "专属")[0].name);
    // 本地化以后同名的两组也要显示主机名。
    const same = buildCascaderGroups(models, "专属", { "p-a": "Qwen", "p-b": "qwen" });
    expect(same.map((g) => g.host)).toEqual(["a.example.com", "b.example.com"]);
  });

  it("没有 source 的目录按 capabilities.brand 分组，专属排最前，没有品牌的归「其他」", () => {
    const brandA = { id: "brand-a", name: "品牌甲" };
    const groups = buildCascaderGroups(
      [
        model("m-1", { brand: brandA }),
        model("m-2", { accessScope: "dedicated", brand: brandA }),
        model("m-3", { brand: brandA }),
        model("m-4"),
      ],
      "专属",
    );
    expect(groups.map((g) => [g.label, g.bySource, g.models.map((m) => m.key)])).toEqual([
      ["专属", false, ["m-2"]],
      ["品牌甲", false, ["m-1", "m-3"]],
      [companyForModel(undefined), false, ["m-4"]],
    ]);
    expect(groups[1].brand).toEqual(brandA);
    expect(groups[2].brand).toBeUndefined();
  });
});

describe("模型行的名字（友好名为主，API 原名作副标题）", () => {
  it("有友好名时友好名为主、API 原名作副标题", () => {
    expect(
      modelRowNames(
        model("qwen-plus", {
          displayName: "Qwen Plus 自定义",
          providerModelName: "qwen-plus",
          source: viaA,
        }),
      ),
    ).toEqual({ title: "Qwen Plus 自定义", apiName: "qwen-plus" });
  });

  it("display_name 只是 API 名时，用 API 名排出可读名字，副标题仍给 API 原名", () => {
    expect(
      modelRowNames(model("minimax-m4", { providerModelName: "MiniMax-M4", source: viaA })),
    ).toEqual({ title: "MiniMax M4", apiName: "MiniMax-M4" });
  });

  it("排出来和 API 名一样时不重复副标题", () => {
    // 只差大小写也算同名。
    expect(modelRowNames(model("glm", { source: viaA }))).toEqual({ title: "Glm", apiName: null });
    expect(modelRowNames(model("Kimi", { source: viaA }))).toEqual({
      title: "Kimi",
      apiName: null,
    });
  });

  it.each([
    ["glm-5-4", "Glm 5.4"],
    ["qwen4-35b-a3b", "Qwen4 35B A3B"],
    ["MiniMax/MiniMax-M3.1-Flash", "MiniMax M3.1 Flash"],
    ["claude-opus-4-5", "Claude Opus 4.5"],
    ["cmaas-qwen3.8-flash", "Cmaas Qwen3.8 Flash"],
  ])("API 名 %s 排成 %s", (api, readable) => {
    expect(readableModelName(api)).toBe(readable);
  });

  it("团队版（没有 source）原样显示 display_name，不加副标题", () => {
    expect(
      modelRowNames(model("k", { displayName: "运营起的名", providerModelName: "up-name" })),
    ).toEqual({ title: "运营起的名", apiName: null });
  });
});
