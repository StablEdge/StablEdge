import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  evaluatePanicStrategy,
  readPanicStrategyFiles,
  REQUIRED_MANIFESTS,
  RULE,
  stripTomlComment,
} from "./check-panic-strategy.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHELL = "src-tauri/theme-shell/Cargo.toml";

const one = (text, file = SHELL) => evaluatePanicStrategy([{ file, text }]);

test("panic = abort in a profile is reported with its line", () => {
  const found = one('[package]\nname = "x"\n\n[profile.release]\npanic = "abort"\n');
  assert.equal(found.length, 1);
  assert.equal(found[0].rule, RULE);
  assert.equal(found[0].file, SHELL);
  assert.equal(found[0].line, 5);
});

test("spacing, single quotes and rustflags variants are reported", () => {
  assert.equal(one("panic='abort'").length, 1);
  assert.equal(one('  panic   =   "abort"  # tail').length, 1);
  assert.equal(one('rustflags = ["-C", "panic=abort"]').length, 1);
});

test("unwind and comments mentioning abort pass", () => {
  assert.deepEqual(one('[profile.release]\npanic = "unwind"\n'), []);
  assert.deepEqual(
    one('# 不许写 panic = "abort"\npanic = "unwind" # abort 会让 catch_unwind 失效'),
    [],
  );
  assert.deepEqual(one('description = "no # comment here" # panic = "abort"'), []);
});

test("toml comments are stripped outside quotes only", () => {
  assert.equal(stripTomlComment('a = "x#y" # c'), 'a = "x#y" ');
  assert.equal(stripTomlComment("a = 'x#y'"), "a = 'x#y'");
  assert.equal(stripTomlComment("# all"), "");
});

test("a missing required manifest is reported, a missing optional config is not", () => {
  const found = evaluatePanicStrategy([
    { file: SHELL, text: null },
    { file: ".cargo/config.toml", text: null },
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].file, SHELL);
});

test("the repository manifests keep panic = unwind", () => {
  const files = readPanicStrategyFiles(DESKTOP_ROOT);
  for (const file of REQUIRED_MANIFESTS) {
    assert.ok(files.find((item) => item.file === file)?.text, `${file} should exist`);
  }
  assert.deepEqual(evaluatePanicStrategy(files), []);
});
