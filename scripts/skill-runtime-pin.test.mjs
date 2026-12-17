// Skill TypeScript 运行时随包预装（Q500-D）：src-tauri/resources/skill-runtime 的版本钉死、lock 自洽、
// 打包映射、宿主 / NSIS 目录名一致，以及覆盖安装前的整目录重置接线。查找优先级的单测在
// src-tauri/src/runtime_bin_tsx.rs（cargo test runtime_bin::tsx）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { RULE, SKILL_RUNTIME_RESET_MACRO, findPurgeViolations } from "./check-uninstall-purge.mjs";
import { THIRD_PARTY_LOCALHOST_EXEMPT_PREFIXES } from "./release-literals.mjs";
import { FILES, loadSources, readDefines, repo } from "./uninstall-purge-nsis.mjs";

const RUNTIME_DIR = "src-tauri/resources/skill-runtime";
const REGISTRY = "https://registry.npmjs.org/";
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const NM = "node_modules/";

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(repo, rel), "utf8"));
const readText = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");
const manifest = () => readJson(`${RUNTIME_DIR}/package.json`);
const lockPackages = () => readJson(`${RUNTIME_DIR}/package-lock.json`).packages;

/** 只认本 lock 里出现的三种写法：精确版本、`^x.y.z`、`~x.y.z`。 */
function satisfies(version, range) {
  const parse = (v) => v.split(".").map(Number);
  const [op, base] = /^[\^~]/.test(range) ? [range[0], range.slice(1)] : ["", range];
  assert.match(base, EXACT_VERSION, `unsupported range ${range}`);
  if (op === "") return version === base;
  const [ma, mi, pa] = parse(version);
  const [bma, bmi, bpa] = parse(base);
  const notBelow = ma > bma || (ma === bma && (mi > bmi || (mi === bmi && pa >= bpa)));
  if (!notBelow) return false;
  if (op === "~" || bma === 0) return ma === bma && mi === bmi;
  return ma === bma;
}

test("tsx is pinned to an exact version and the lock root matches package.json", () => {
  const pkg = manifest();
  assert.deepEqual(Object.keys(pkg.dependencies), ["tsx"]);
  assert.match(pkg.dependencies.tsx, EXACT_VERSION);
  assert.equal(pkg.devDependencies, undefined);
  const packages = lockPackages();
  assert.deepEqual(packages[""].dependencies, pkg.dependencies);
  assert.equal(packages[`${NM}tsx`].version, pkg.dependencies.tsx);
});

test("the lock is flat, production-only and every tarball is pinned by integrity", () => {
  for (const [key, entry] of Object.entries(lockPackages())) {
    if (key === "") continue;
    assert.ok(key.startsWith(NM), key);
    assert.ok(!key.slice(NM.length).includes(`/${NM}`), `nested package ${key}`);
    assert.equal(entry.dev, undefined, `${key} is marked dev`);
    assert.ok(entry.resolved?.startsWith(REGISTRY), `${key} resolved ${entry.resolved}`);
    assert.match(entry.integrity ?? "", /^sha512-/, `${key} integrity`);
  }
});

test("every declared dependency resolves to a matching locked version", () => {
  const packages = lockPackages();
  for (const [key, entry] of Object.entries(packages)) {
    const required = { ...entry.dependencies, ...entry.optionalDependencies };
    for (const [name, range] of Object.entries(required)) {
      const dep = packages[`${NM}${name}`];
      assert.ok(dep, `${key || "<root>"} needs ${name}`);
      assert.ok(satisfies(dep.version, range), `${name}@${dep.version} vs ${range}`);
    }
  }
  const esbuild = packages[`${NM}esbuild`];
  const platforms = Object.keys(esbuild.optionalDependencies);
  assert.ok(platforms.includes("@esbuild/win32-x64"));
  for (const name of platforms) {
    assert.equal(packages[`${NM}${name}`].version, esbuild.version, name);
    assert.equal(packages[`${NM}${name}`].optional, true, name);
  }
});

test("the satisfies helper follows npm semantics for the ranges in the lock", () => {
  assert.ok(satisfies("0.27.7", "~0.27.0"));
  assert.ok(!satisfies("0.28.0", "~0.27.0"));
  assert.ok(satisfies("4.14.0", "^4.7.5"));
  assert.ok(!satisfies("4.7.4", "^4.7.5"));
  assert.ok(!satisfies("5.0.0", "^4.7.5"));
  assert.ok(!satisfies("0.26.0", "^0.27.0"));
  assert.ok(satisfies("1.0.0", "1.0.0"));
});

test("the bundle maps the pre-installed node_modules and nothing from the repo root", () => {
  const resources = readJson("src-tauri/tauri.conf.json").bundle.resources;
  const keys = Object.keys(resources);
  assert.equal(resources["resources/skill-runtime/node_modules/"], "skill-runtime/node_modules/");
  assert.deepEqual(
    keys.filter((key) => key.startsWith("../node_modules/")),
    [],
    "resources must not ship the repository's own node_modules",
  );
});

test("host, installer and release checks agree on the directory name", () => {
  const rust = /pub const DIR_SKILL_RUNTIME: &str = "([^"]+)";/.exec(
    readText("src-tauri/src/runtime_bin.rs"),
  )?.[1];
  const nsis = readDefines(readText(FILES.nsh)).STABLEDGE_SKILL_RUNTIME_DIR;
  assert.equal(rust, "skill-runtime");
  assert.equal(nsis, rust);
  assert.equal(path.basename(RUNTIME_DIR), rust);
  assert.ok(THIRD_PARTY_LOCALHOST_EXEMPT_PREFIXES.includes(`${rust}/`));
});

test("install scripts pre-install the runtime from its own lock", () => {
  const { scripts } = readJson("package.json");
  assert.equal(
    scripts["skill-runtime:install"],
    `npm ci --prefix ${RUNTIME_DIR} --no-audit --no-fund`,
  );
  assert.ok(scripts.postinstall.includes("npm run skill-runtime:install"));
  assert.ok(readText("scripts/release.mjs").includes('["run", "skill-runtime:install"]'));
});

test("PREINSTALL resets the bundled runtime after the kill, and miswiring is reported", () => {
  const sources = loadSources();
  const wiring = (hits) => hits.filter((hit) => hit.rule === RULE.HOOK_WIRING);
  assert.deepEqual(wiring(findPurgeViolations(sources)), []);
  const line = new RegExp(`^\\s*!insertmacro ${SKILL_RUNTIME_RESET_MACRO}\\s*\\r?\\n`, "m");
  assert.match(sources.hooks, line);
  const unwired = { ...sources, hooks: sources.hooks.replace(line, "") };
  assert.equal(wiring(findPurgeViolations(unwired)).length, 1);
  const kill = /^(\s*)!insertmacro KillBundledAppProcesses\s*\r?\n/m;
  const early = {
    ...unwired,
    hooks: unwired.hooks.replace(
      kill,
      (all, indent) => `${indent}!insertmacro ${SKILL_RUNTIME_RESET_MACRO}\n${all}`,
    ),
  };
  assert.equal(wiring(findPurgeViolations(early)).length, 1);
});
