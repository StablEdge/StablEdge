import { beforeEach, describe, expect, it, vi } from "vitest";

const previewPluginPackage = vi.fn();
vi.mock("../../platform/pluginWorkspace", () => ({
  previewPluginPackage: (path: string) => previewPluginPackage(path),
}));

import type { PluginManifest } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { abilityFileExtension, routeAbilityInstall } from "./abilityInstallRoute";

const manifest = { plugin_id: "com.demo.plugin" } as unknown as PluginManifest;

function hostError(code: string): CommandError {
  return new CommandError({ code, message: code, retryable: false });
}

beforeEach(() => {
  previewPluginPackage.mockReset();
});

describe("abilityFileExtension", () => {
  it("取小写扩展名，兼容两种分隔符", () => {
    expect(abilityFileExtension("C:\\tmp\\Pack.SEPlugin")).toBe("seplugin");
    expect(abilityFileExtension("/home/me/skill.zip")).toBe("zip");
  });

  it("无扩展名与隐藏文件都返回空串", () => {
    expect(abilityFileExtension("/home/me/archive")).toBe("");
    expect(abilityFileExtension("/home/me/.gitignore")).toBe("");
  });
});

describe("routeAbilityInstall", () => {
  it("能解析出插件清单就走插件，并把清单带回去", async () => {
    previewPluginPackage.mockResolvedValue(manifest);

    await expect(routeAbilityInstall("/tmp/thing.zip")).resolves.toEqual({
      target: "plugin",
      path: "/tmp/thing.zip",
      manifest,
    });
  });

  it("zip 里没有 plugin.json 就改走技能", async () => {
    previewPluginPackage.mockRejectedValue(hostError(ERROR_CODE.PLUGIN_MANIFEST_INVALID));

    await expect(routeAbilityInstall("/tmp/thing.zip")).resolves.toEqual({
      target: "skill",
      path: "/tmp/thing.zip",
    });
  });

  it("插件包被拒（签名等）时抛原始错误，不悄悄改走技能", async () => {
    previewPluginPackage.mockRejectedValue(hostError(ERROR_CODE.PLUGIN_SIGNATURE_INVALID));

    await expect(routeAbilityInstall("/tmp/thing.zip")).rejects.toMatchObject({
      code: ERROR_CODE.PLUGIN_SIGNATURE_INVALID,
    });
  });

  it(".seplugin 声明了意图：解析失败也报插件的错", async () => {
    previewPluginPackage.mockRejectedValue(hostError(ERROR_CODE.PLUGIN_MANIFEST_INVALID));

    await expect(routeAbilityInstall("/tmp/thing.seplugin")).rejects.toMatchObject({
      code: ERROR_CODE.PLUGIN_MANIFEST_INVALID,
    });
  });

  it("既不是 zip 也不是 seplugin 时直接走技能，不打扰宿主", async () => {
    await expect(routeAbilityInstall("/tmp/skills/my-skill.tar")).resolves.toEqual({
      target: "skill",
      path: "/tmp/skills/my-skill.tar",
    });
    expect(previewPluginPackage).not.toHaveBeenCalled();
  });
});
