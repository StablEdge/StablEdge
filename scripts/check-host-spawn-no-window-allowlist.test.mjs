import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ALLOWLIST_FILE,
  SCOPE,
  entriesFor,
  isFileExempt,
  isSiteExempt,
  loadAllowlist,
  parseAllowlist,
  staleAllowlistEntries,
} from "./check-host-spawn-no-window-allowlist.mjs";
import { LANG, RULE } from "./check-host-spawn-no-window-shared.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUST_FILE = "src-tauri/src/commands/office.rs";
const PY_FILE = "python/app/api/code_routes.py";
const MATCH = "Command::new(app.exe_path)";
const REASON = "用户主动在外部 Office 应用里打开文件，需要可见窗口";

const entry = (overrides = {}) => ({
  lang: LANG.RUST,
  file: RUST_FILE,
  function: "office_open_external",
  match: MATCH,
  reason: REASON,
  ...overrides,
});
const rules = (problems) => problems.map((problem) => problem.rule);
const texts = (problems) => problems.map((problem) => problem.text);
const definesFunction = {
  [LANG.RUST]: (code, name) => code.includes(`fn ${name}(`),
  [LANG.PYTHON]: (code, name) => code.includes(`def ${name}(`),
  [LANG.NODE]: (code, name) => code.includes(`function ${name}(`),
};
const rustInfo = (siteTexts, code = "pub fn office_open_external() {}") => ({
  lang: LANG.RUST,
  code,
  siteTexts,
});

function withTempRoot(write, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-allowlist-"));
  try {
    const file = path.join(root, ...ALLOWLIST_FILE.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (write !== null) fs.writeFileSync(file, write, "utf8");
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("a valid entry is normalised and defaults to site scope", () => {
  const { entries, problems } = parseAllowlist({
    entries: [entry({ file: "src-tauri\\src\\commands\\office.rs", reason: `  ${REASON}  ` })],
  });
  assert.deepEqual(problems, []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].file, RUST_FILE);
  assert.equal(entries[0].scope, SCOPE.SITE);
  assert.equal(entries[0].reason, REASON);
  assert.equal(entries[0].function, "office_open_external");
  assert.ok(Object.isFrozen(entries[0]));
});

test("missing, empty or blank reasons are rejected", () => {
  const withoutReason = entry();
  delete withoutReason.reason;
  for (const item of [withoutReason, entry({ reason: "" }), entry({ reason: "   \t" })]) {
    const { entries, problems } = parseAllowlist({ entries: [item] });
    assert.deepEqual(entries, []);
    assert.deepEqual(rules(problems), [RULE.ALLOWLIST_INVALID]);
    assert.match(problems[0].text, /reason must be a non-empty string/);
    assert.equal(problems[0].file, `${ALLOWLIST_FILE}#0`);
  }
});

test("bad lang, scope, function, file and match are each reported", () => {
  const { entries, problems } = parseAllowlist({
    entries: [entry({ lang: "go", scope: "dir", function: " ", file: "", match: 7 })],
  });
  assert.deepEqual(entries, []);
  const found = texts(problems).join("\n");
  for (const fragment of ["lang must be", "scope must be", "function must be", "file must be"]) {
    assert.ok(found.includes(fragment), `${fragment} missing in ${found}`);
  }
  assert.ok(found.includes("match must be"));
  assert.ok(rules(problems).every((rule) => rule === RULE.ALLOWLIST_INVALID));
});

test("non-object entries and a bad top level are rejected", () => {
  assert.deepEqual(rules(parseAllowlist([entry()]).problems), [RULE.ALLOWLIST_INVALID]);
  assert.deepEqual(rules(parseAllowlist(null).problems), [RULE.ALLOWLIST_INVALID]);
  assert.deepEqual(rules(parseAllowlist({ entries: {} }).problems), [RULE.ALLOWLIST_INVALID]);
  const { entries, problems } = parseAllowlist({ entries: ["x", null, [entry()]] });
  assert.deepEqual(entries, []);
  assert.deepEqual(texts(problems), Array(3).fill("entry must be an object"));
});

test("duplicate lang + file + match is rejected, other langs are not duplicates", () => {
  const { entries, problems } = parseAllowlist({
    entries: [entry(), entry({ reason: "again" }), entry({ lang: LANG.NODE })],
  });
  assert.equal(entries.length, 2);
  assert.deepEqual(rules(problems), [RULE.ALLOWLIST_INVALID]);
  assert.equal(problems[0].file, `${ALLOWLIST_FILE}#1`);
  assert.match(problems[0].text, /duplicate entry/);
});

test("an unreadable or malformed allowlist file is reported, not treated as empty", () => {
  withTempRoot(null, (root) => {
    const { entries, problems } = loadAllowlist(root);
    assert.deepEqual(entries, []);
    assert.deepEqual(rules(problems), [RULE.ALLOWLIST_INVALID]);
    assert.match(problems[0].text, /^unreadable: /);
  });
  withTempRoot("{ not json", (root) => {
    assert.deepEqual(rules(loadAllowlist(root).problems), [RULE.ALLOWLIST_INVALID]);
  });
  withTempRoot(JSON.stringify({ entries: [entry()] }), (root) => {
    const { entries, problems } = loadAllowlist(root);
    assert.deepEqual(problems, []);
    assert.equal(entries.length, 1);
  });
});

test("the repository allowlist parses cleanly and every entry has a reason", () => {
  const { entries, problems } = loadAllowlist(REPO_ROOT);
  assert.deepEqual(problems, []);
  assert.ok(entries.length > 0);
  for (const item of entries) {
    assert.ok(item.reason.length > 0, `${item.file} ${item.match} has no reason`);
  }
});

test("site and file scope exemptions only apply to their own entries", () => {
  const { entries } = parseAllowlist({
    entries: [
      entry(),
      entry({ lang: LANG.PYTHON, file: PY_FILE, match: "Popen(", scope: SCOPE.FILE }),
    ],
  });
  const rust = entriesFor(entries, LANG.RUST, RUST_FILE);
  const python = entriesFor(entries, LANG.PYTHON, PY_FILE);
  assert.equal(rust.length, 1);
  assert.equal(entriesFor(entries, LANG.NODE, RUST_FILE).length, 0);
  assert.equal(isFileExempt(rust), false);
  assert.equal(isFileExempt(python), true);
  assert.equal(isSiteExempt(rust, `let mut c = ${MATCH};`), true);
  assert.equal(isSiteExempt(rust, "let mut c = Command::new(other);"), false);
  assert.equal(isSiteExempt(python, "subprocess.Popen(cmd)"), false);
});

test("an entry that still matches a spawn site in its function is not stale", () => {
  const { entries } = parseAllowlist({ entries: [entry()] });
  const scanned = new Map([[RUST_FILE, rustInfo([`let c = ${MATCH};`])]]);
  assert.deepEqual(staleAllowlistEntries(entries, scanned, null, definesFunction), []);
});

test("stale entries: match gone, function gone, wrong lang", () => {
  const { entries } = parseAllowlist({ entries: [entry()] });
  const cases = [
    [rustInfo(["Command::new(other)"]), "no spawn site contains match"],
    [rustInfo([MATCH], "pub fn renamed() {}"), "function office_open_external not found"],
    [{ ...rustInfo([MATCH]), lang: LANG.NODE }, "file is node, entry says rust"],
  ];
  for (const [info, reason] of cases) {
    const scanned = new Map([[RUST_FILE, info]]);
    const found = staleAllowlistEntries(entries, scanned, null, definesFunction);
    assert.deepEqual(rules(found), [RULE.EXEMPTION_STALE]);
    assert.equal(found[0].file, RUST_FILE);
    assert.equal(found[0].text, `${MATCH} (${reason})`);
  }
});

test("an entry without function only needs its match", () => {
  const { entries } = parseAllowlist({ entries: [entry({ function: undefined })] });
  const scanned = new Map([[RUST_FILE, rustInfo([MATCH], "")]]);
  assert.equal(entries[0].function, null);
  assert.deepEqual(staleAllowlistEntries(entries, scanned, null, definesFunction), []);
});

test("unscanned files are stale repo-wide, but only when provided in unit runs", () => {
  const { entries } = parseAllowlist({ entries: [entry()] });
  const none = new Map();
  const repoWide = staleAllowlistEntries(entries, none, null, definesFunction);
  assert.deepEqual(texts(repoWide), [`${MATCH} (file not scanned)`]);
  assert.deepEqual(staleAllowlistEntries(entries, none, new Set(), definesFunction), []);
  const provided = new Set([RUST_FILE]);
  const unit = staleAllowlistEntries(entries, none, provided, definesFunction);
  assert.deepEqual(rules(unit), [RULE.EXEMPTION_STALE]);
});
