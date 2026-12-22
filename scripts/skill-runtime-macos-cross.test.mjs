// mac 分支（保护清单 §65）：交叉编 Intel 时随包 skill-runtime 换成目标架构的 esbuild。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { resolveMacosTarget } from "./macos-target.mjs";
import {
  crossNpmCiArgs,
  esbuildPlatformPackage,
  foreignEsbuildPackages,
  isMachOHeader,
  provisionCrossSkillRuntime,
  SKILL_RUNTIME_REL,
} from "./skill-runtime-macos-cross.mjs";

const INTEL_CROSS = resolveMacosTarget({
  env: { STABLEDGE_MACOS_TARGET: "x86_64" },
  nodeArch: "arm64",
});

test("npm ci 参数：不跑安装脚本，按目标 cpu / os 选可选依赖", () => {
  assert.deepEqual(crossNpmCiArgs("x86_64"), [
    "ci",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--cpu=x64",
    "--os=darwin",
  ]);
  assert.equal(crossNpmCiArgs("aarch64").at(-2), "--cpu=arm64");
  assert.throws(() => crossNpmCiArgs("ppc"));
});

test("esbuild 平台包名与残留判断", () => {
  assert.equal(esbuildPlatformPackage("x86_64"), "@esbuild/darwin-x64");
  assert.deepEqual(foreignEsbuildPackages(["darwin-x64"], "x86_64"), []);
  assert.deepEqual(foreignEsbuildPackages(["darwin-arm64", "darwin-x64"], "x86_64"), [
    "darwin-arm64",
  ]);
});

test("Mach-O 头识别（thin / fat 两种字节序），脚本与空文件不是", () => {
  assert.ok(isMachOHeader(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])));
  assert.ok(isMachOHeader(Buffer.from([0xca, 0xfe, 0xba, 0xbe])));
  assert.ok(!isMachOHeader(Buffer.from("#!/u")));
  assert.ok(!isMachOHeader(Buffer.alloc(0)));
});

function fakeTree(withForeign) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "srt-"));
  const nm = path.join(root, SKILL_RUNTIME_REL, "node_modules");
  const bin = path.join(nm, "@esbuild", "darwin-x64", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "esbuild"), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2]));
  if (withForeign) fs.mkdirSync(path.join(nm, "@esbuild", "darwin-arm64"));
  fs.mkdirSync(path.join(nm, "esbuild", "bin"), { recursive: true });
  fs.writeFileSync(path.join(nm, "esbuild", "bin", "esbuild"), "#!/usr/bin/env node\n");
  return { root, nm };
}

function fakeSpawn(calls, lipoArchs = "x86_64") {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts?.cwd });
    if (cmd === "lipo") return { status: 0, stdout: `${lipoArchs}\n` };
    return { status: 0 };
  };
}

test("交叉装好后：目标二进制复制到 esbuild/bin/esbuild，并逐个 lipo 核对", () => {
  const { root, nm } = fakeTree(false);
  const calls = [];
  const problems = provisionCrossSkillRuntime({
    root,
    target: INTEL_CROSS,
    spawn: fakeSpawn(calls),
    log: () => {},
  });
  assert.deepEqual(problems, []);
  assert.equal(calls[0].cwd, path.join(root, SKILL_RUNTIME_REL));
  assert.ok(calls[0].args.includes("--cpu=x64"));
  assert.ok(isMachOHeader(fs.readFileSync(path.join(nm, "esbuild", "bin", "esbuild"))));
  assert.equal(calls.filter((c) => c.cmd === "lipo").length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test("架构不对或残留别的平台包时报问题", () => {
  const { root } = fakeTree(true);
  const problems = provisionCrossSkillRuntime({
    root,
    target: INTEL_CROSS,
    spawn: fakeSpawn([], "arm64"),
    log: () => {},
  });
  assert.ok(problems.some((p) => p.includes("darwin-arm64")));
  assert.ok(problems.some((p) => p.includes("目标需要 x86_64")));
  fs.rmSync(root, { recursive: true, force: true });
});

test("npm ci 失败时直接返回，不动文件", () => {
  const { root, nm } = fakeTree(false);
  const problems = provisionCrossSkillRuntime({
    root,
    target: INTEL_CROSS,
    spawn: () => ({ status: 1 }),
    log: () => {},
  });
  assert.match(problems[0], /exit=1/);
  assert.equal(
    fs.readFileSync(path.join(nm, "esbuild", "bin", "esbuild"), "utf8"),
    "#!/usr/bin/env node\n",
  );
  fs.rmSync(root, { recursive: true, force: true });
});
