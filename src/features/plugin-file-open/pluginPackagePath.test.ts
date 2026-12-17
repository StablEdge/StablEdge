import { describe, expect, it } from "vitest";
import {
  ABILITY_ARCHIVE_EXTENSIONS,
  PLUGIN_PACKAGE_EXTENSION,
} from "../skills/abilityInstallRoute";
import { isPluginPackagePath } from "./pluginPackagePath";

describe("isPluginPackagePath", () => {
  it("matches the .seplugin suffix in any letter case and with either separator", () => {
    expect(isPluginPackagePath("D:/out/writer.seplugin")).toBe(true);
    expect(isPluginPackagePath("D:\\out\\Writer.SEPLUGIN")).toBe(true);
    expect(isPluginPackagePath("/home/u/a.SePlugin")).toBe(true);
    expect(isPluginPackagePath("writer-studio.seplugin")).toBe(true);
    expect(isPluginPackagePath("my.plugin.v2.seplugin")).toBe(true);
  });

  it("rejects other suffixes, near misses and suffix-only names", () => {
    expect(isPluginPackagePath("D:/out/writer.zip")).toBe(false);
    expect(isPluginPackagePath("D:/out/writer.seplugin.zip")).toBe(false);
    expect(isPluginPackagePath("D:/out/writer.seplugins")).toBe(false);
    expect(isPluginPackagePath("D:/out/writer_seplugin")).toBe(false);
    expect(isPluginPackagePath("D:/out/seplugin")).toBe(false);
    // 点开头的文件名不算扩展名（与能力安装的后缀判定一致）。
    expect(isPluginPackagePath("D:/out/.seplugin")).toBe(false);
    expect(isPluginPackagePath("")).toBe(false);
  });

  it("only looks at the last path segment", () => {
    expect(isPluginPackagePath("D:/a.seplugin/readme.md")).toBe(false);
    expect(isPluginPackagePath("D:/out/a.seplugin/")).toBe(false);
  });

  it("shares the suffix constant with the ability install route", () => {
    expect(PLUGIN_PACKAGE_EXTENSION).toBe("seplugin");
    expect(ABILITY_ARCHIVE_EXTENSIONS).toContain(PLUGIN_PACKAGE_EXTENSION);
  });
});
