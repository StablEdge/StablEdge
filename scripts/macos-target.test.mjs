import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import {
  archsInclude,
  checkBinaryArch,
  describeMacosTarget,
  hostMacosArch,
  hostSidecarPlaceholderNames,
  MacosTargetError,
  macosTauriTargetTriple,
  parseLipoArchs,
  resolveMacosTarget,
} from "./macos-target.mjs";
import { resolveReleaseDir } from "./target-dir.mjs";

describe("resolveMacosTarget", () => {
  it("未设变量 = 本机架构，且不算显式、不交叉（Apple 芯片默认行为）", () => {
    const t = resolveMacosTarget({ env: {}, nodeArch: "arm64" });
    assert.deepEqual(t, {
      arch: "aarch64",
      rustTriple: "aarch64-apple-darwin",
      pkgArch: "aarch64",
      swiftArch: "arm64",
      hostArchitectures: "arm64",
      hostArch: "aarch64",
      hostSwiftArch: "arm64",
      explicit: false,
      cross: false,
    });
  });

  it("空串等同未设", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "  " }, nodeArch: "x64" });
    assert.equal(t.arch, "x86_64");
    assert.equal(t.explicit, false);
  });

  it("Intel 目标：PKG 文件名沿用 x64，Distribution 用 x86_64；arm 本机上是交叉编译", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "x86_64" }, nodeArch: "arm64" });
    assert.equal(t.rustTriple, "x86_64-apple-darwin");
    assert.equal(t.pkgArch, "x64");
    assert.equal(t.swiftArch, "x86_64");
    assert.equal(t.hostArchitectures, "x86_64");
    assert.equal(t.hostSwiftArch, "arm64");
    assert.equal(t.explicit, true);
    assert.equal(t.cross, true);
  });

  it("显式设成本机架构：显式但不交叉", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "aarch64" }, nodeArch: "arm64" });
    assert.equal(t.explicit, true);
    assert.equal(t.cross, false);
  });

  it("非法值直接报错（别名也不接受）", () => {
    for (const bad of ["x64", "arm64", "universal", "X86_64"]) {
      assert.throws(
        () => resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: bad }, nodeArch: "arm64" }),
        MacosTargetError,
      );
    }
  });

  it("本机架构不认识且未显式设置时报错", () => {
    assert.equal(hostMacosArch("ppc64"), null);
    assert.throws(() => resolveMacosTarget({ env: {}, nodeArch: "ppc64" }), MacosTargetError);
  });

  it("只有显式设置才给 tauri 传 --target", () => {
    assert.equal(macosTauriTargetTriple({ env: {}, nodeArch: "arm64" }), null);
    assert.equal(
      macosTauriTargetTriple({ env: { STABLEDGE_MACOS_TARGET: "x86_64" }, nodeArch: "arm64" }),
      "x86_64-apple-darwin",
    );
  });

  it("日志描述带 triple 与交叉标记", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "x86_64" }, nodeArch: "arm64" });
    assert.equal(describeMacosTarget(t), "x86_64 (x86_64-apple-darwin, cross from aarch64)");
  });
});

describe("hostSidecarPlaceholderNames（保护清单 §53）", () => {
  it("arm 本机交叉编 Intel：给本机 aarch64 triple 的两个 sidecar 占位", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "x86_64" }, nodeArch: "arm64" });
    assert.deepEqual(hostSidecarPlaceholderNames(t), [
      "agent-sidecar-aarch64-apple-darwin",
      "channel-connector-aarch64-apple-darwin",
    ]);
  });

  it("Intel 本机交叉编 arm：占位 x86_64 triple", () => {
    const t = resolveMacosTarget({ env: { STABLEDGE_MACOS_TARGET: "aarch64" }, nodeArch: "x64" });
    assert.deepEqual(hostSidecarPlaceholderNames(t), [
      "agent-sidecar-x86_64-apple-darwin",
      "channel-connector-x86_64-apple-darwin",
    ]);
  });

  it("非交叉编译（含显式设成本机）与 Windows 的 null 都不占位", () => {
    assert.deepEqual(
      hostSidecarPlaceholderNames(resolveMacosTarget({ env: {}, nodeArch: "arm64" })),
      [],
    );
    const explicitHost = resolveMacosTarget({
      env: { STABLEDGE_MACOS_TARGET: "aarch64" },
      nodeArch: "arm64",
    });
    assert.deepEqual(hostSidecarPlaceholderNames(explicitHost), []);
    assert.deepEqual(hostSidecarPlaceholderNames(null), []);
  });
});

describe("lipo 解析", () => {
  it("thin / universal / 空输出", () => {
    assert.deepEqual(parseLipoArchs("x86_64\n"), ["x86_64"]);
    assert.deepEqual(parseLipoArchs("x86_64 arm64\n"), ["x86_64", "arm64"]);
    assert.equal(parseLipoArchs(""), null);
    assert.equal(archsInclude(["x86_64", "arm64"], "arm64"), true);
    assert.equal(archsInclude(["arm64"], "x86_64"), false);
    assert.equal(archsInclude(null, "arm64"), false);
  });

  it("checkBinaryArch：通过返回 null，架构不符 / 读不到返回原因", () => {
    const fake =
      (stdout, status = 0) =>
      () => ({ status, stdout });
    const target = { swiftArch: "x86_64" };
    assert.equal(checkBinaryArch("/x", target, fake("x86_64\n")), null);
    assert.match(checkBinaryArch("/x", target, fake("arm64\n")), /arm64.*x86_64/);
    assert.match(checkBinaryArch("/x", target, fake("", 1)), /无法读取架构/);
  });
});

describe("resolveReleaseDir", () => {
  const root = path.resolve("/repo");
  const prevTargetDir = process.env.CARGO_TARGET_DIR;
  const withoutCargoTargetDir = (fn) => {
    delete process.env.CARGO_TARGET_DIR;
    try {
      fn();
    } finally {
      if (prevTargetDir !== undefined) process.env.CARGO_TARGET_DIR = prevTargetDir;
    }
  };

  it("Windows 不受 STABLEDGE_MACOS_TARGET 影响", () => {
    withoutCargoTargetDir(() => {
      assert.equal(
        resolveReleaseDir(root, { platform: "win32", env: { STABLEDGE_MACOS_TARGET: "x86_64" } }),
        path.join(root, "src-tauri", "target", "release"),
      );
    });
  });

  it("darwin 未设变量：与原来一致", () => {
    withoutCargoTargetDir(() => {
      assert.equal(
        resolveReleaseDir(root, { platform: "darwin", env: {} }),
        path.join(root, "src-tauri", "target", "release"),
      );
    });
  });

  it("darwin 显式目标：落到 <target>/<triple>/release", () => {
    withoutCargoTargetDir(() => {
      assert.equal(
        resolveReleaseDir(root, { platform: "darwin", env: { STABLEDGE_MACOS_TARGET: "x86_64" } }),
        path.join(root, "src-tauri", "target", "x86_64-apple-darwin", "release"),
      );
    });
  });
});
