import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyMacosCrossHostLinker,
  applyMacosLinkerWorkaround,
  CROSS_HOST_LINKER_SCRIPT,
  NO_FIXUP_CHAINS_FLAG,
} from "./macos-linker-workaround.mjs";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

describe("applyMacosLinkerWorkaround（保护清单 §50）", () => {
  it("非 darwin 不改动", () => {
    for (const platform of ["win32", "linux"]) {
      const env = { RUSTFLAGS: "-C opt-level=3" };
      assert.equal(applyMacosLinkerWorkaround(env, platform), null);
      assert.deepEqual(env, { RUSTFLAGS: "-C opt-level=3" });
    }
  });

  it("darwin 未设 RUSTFLAGS 时补上", () => {
    const env = {};
    assert.equal(applyMacosLinkerWorkaround(env, "darwin"), "RUSTFLAGS");
    assert.equal(env.RUSTFLAGS, NO_FIXUP_CHAINS_FLAG);
  });

  it("darwin 已有其它 RUSTFLAGS 时追加，已有同参数不重复", () => {
    const env = { RUSTFLAGS: "-C target-cpu=native" };
    applyMacosLinkerWorkaround(env, "darwin");
    assert.equal(env.RUSTFLAGS, `-C target-cpu=native ${NO_FIXUP_CHAINS_FLAG}`);
    assert.equal(applyMacosLinkerWorkaround(env, "darwin"), null);
    assert.equal(env.RUSTFLAGS, `-C target-cpu=native ${NO_FIXUP_CHAINS_FLAG}`);
  });

  it("darwin 设了 CARGO_ENCODED_RUSTFLAGS 时追加到它", () => {
    const env = { CARGO_ENCODED_RUSTFLAGS: "-Copt-level=3", RUSTFLAGS: "ignored" };
    assert.equal(applyMacosLinkerWorkaround(env, "darwin"), "CARGO_ENCODED_RUSTFLAGS");
    assert.equal(
      env.CARGO_ENCODED_RUSTFLAGS,
      "-Copt-level=3\x1f-C\x1flink-arg=-Wl,-no_fixup_chains",
    );
    assert.equal(env.RUSTFLAGS, "ignored");
    assert.equal(applyMacosLinkerWorkaround(env, "darwin"), null);
  });

  it("打包入口在 main 开头接入", () => {
    for (const name of ["release.mjs", "build-internal.mjs"]) {
      const file = path.join(SCRIPTS, name);
      if (!fs.existsSync(file)) continue; // build-internal.mjs 只在 mac-internal
      const src = fs.readFileSync(file, "utf-8");
      assert.match(src, /from "\.\/macos-linker-workaround\.mjs"/, `${name} 未导入`);
      assert.match(
        src,
        /function main\(\) \{[\s\S]{0,400}applyMacosLinkerWorkaround\(process\.env\)/,
        `${name} main 未调用`,
      );
    }
  });
});

describe("applyMacosCrossHostLinker（保护清单 §53）", () => {
  const cross = { cross: true, hostArch: "aarch64" };

  it("darwin 交叉编译：本机 triple 的 linker 指向包装脚本", () => {
    const env = {};
    assert.equal(
      applyMacosCrossHostLinker(env, cross, "/x/scripts/", "darwin"),
      "CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER",
    );
    assert.equal(
      env.CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER,
      `/x/scripts/${CROSS_HOST_LINKER_SCRIPT}`,
    );
  });

  it("非交叉、非 darwin、已设该变量、Windows 的 null 都不动", () => {
    const env = { CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER: "/custom" };
    assert.equal(applyMacosCrossHostLinker(env, cross, "/x", "darwin"), null);
    assert.equal(env.CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER, "/custom");
    assert.equal(
      applyMacosCrossHostLinker({}, { cross: false, hostArch: "aarch64" }, "/x", "darwin"),
      null,
    );
    assert.equal(applyMacosCrossHostLinker({}, cross, "/x", "win32"), null);
    assert.equal(applyMacosCrossHostLinker({}, null, "/x", "darwin"), null);
  });

  it("包装脚本存在、可执行、补 -no_fixup_chains，且 release.mjs 已接入", () => {
    const file = path.join(SCRIPTS, CROSS_HOST_LINKER_SCRIPT);
    assert.ok(fs.statSync(file).mode & 0o111, "包装脚本不可执行");
    assert.match(fs.readFileSync(file, "utf-8"), /exec cc "\$@" -Wl,-no_fixup_chains/);
    const src = fs.readFileSync(path.join(SCRIPTS, "release.mjs"), "utf-8");
    assert.match(src, /applyMacosCrossHostLinker\(process\.env, macosTarget, __dirname\)/);
  });
});
