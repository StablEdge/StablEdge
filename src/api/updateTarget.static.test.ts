import { describe, expect, it } from "vitest";

import { STATIC_MANIFEST_TARGET } from "./updatePolicyConstants";
import { resolveUpdateTarget, staticManifestTarget } from "./updateTarget";

/** Me 的静态 latest.json：一个键只挂一个包，macOS 按架构、Linux 按安装包类型分键。 */
describe("staticManifestTarget", () => {
  it("Windows 不加后缀", () => {
    expect(staticManifestTarget(resolveUpdateTarget("windows-x86_64", 26100), "nsis").target).toBe(
      "windows-11",
    );
    expect(staticManifestTarget(resolveUpdateTarget("windows-x86_64", 19045), "nsis").target).toBe(
      "windows-10",
    );
  });

  it("macOS 按架构分键", () => {
    expect(staticManifestTarget(resolveUpdateTarget("darwin-aarch64"), "app").target).toBe(
      "macos-aarch64",
    );
    expect(staticManifestTarget(resolveUpdateTarget("macos-x86_64"), null).target).toBe(
      "macos-x86_64",
    );
  });

  it("出包会发的每种包算出的键正好就是清单键表，不多不少", () => {
    const shipped: Array<[string, number | undefined, string]> = [
      ["windows-x86_64", 26100, "nsis"],
      ["windows-x86_64", 19045, "nsis"],
      ["darwin-aarch64", undefined, "app"],
      ["darwin-x86_64", undefined, "app"],
      ["linux-x86_64", undefined, "deb"],
      ["linux-x86_64", undefined, "rpm"],
    ];
    const keys = shipped.map(
      ([platform, build, bundle]) =>
        staticManifestTarget(resolveUpdateTarget(platform, build), bundle).target,
    );
    expect([...keys].sort()).toEqual(Object.values(STATIC_MANIFEST_TARGET).sort());
  });

  it("Linux 按安装包类型分键，取不到类型时是 unknown", () => {
    expect(staticManifestTarget(resolveUpdateTarget("linux-x86_64"), "deb").target).toBe(
      "linux-deb",
    );
    expect(staticManifestTarget(resolveUpdateTarget("linux-x86_64"), "rpm").target).toBe(
      "linux-rpm",
    );
    expect(staticManifestTarget(resolveUpdateTarget("linux-x86_64"), null).target).toBe(
      "linux-unknown",
    );
  });
});
