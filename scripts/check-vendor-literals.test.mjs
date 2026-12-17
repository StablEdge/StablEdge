import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  KIND,
  VENDORS,
  candidateFiles,
  compareWithAllowlist,
  findVendorLiterals,
  isTestPath,
  loadAllowlist,
  parseAllowlist,
  scanRepo,
  seedAllowlist,
  shrinkAllowlist,
  vendorHome,
} from "./check-vendor-literals.mjs";
import { LANG } from "./check-vendor-literals-lexer.mjs";

const hits = (source, lang = LANG.TS) =>
  findVendorLiterals(source, lang).map((hit) => `${hit.line}:${hit.vendor}/${hit.kind}`);

test("identifiers and string literals are reported in all three languages", () => {
  assert.deepEqual(hits('const SOURCE = "github";'), ["1:github/string"]);
  assert.deepEqual(hits("if (p === PLATFORM.FEISHU_PROJECT) {}"), ["1:feishu/identifier"]);
  assert.deepEqual(hits("const p = `${base}/gitlab/${id}`;"), ["1:gitlab/string"]);
  assert.deepEqual(hits('let id = "lark-cli";', LANG.RUST), ["1:lark/string"]);
  assert.deepEqual(hits('SOURCES = ("dingtalk", other)', LANG.PYTHON), ["1:dingtalk/string"]);
  assert.deepEqual(hits("def sync_linear(i):\n    pass", LANG.PYTHON), ["1:linear/identifier"]);
});

test("every vendor is caught, case-insensitively", () => {
  for (const vendor of VENDORS) {
    assert.deepEqual(hits(`const v = "${vendor.toUpperCase()}";`), [`1:${vendor}/string`]);
  }
});

test("camelCase, snake_case and two-word spellings split on word boundaries", () => {
  assert.deepEqual(hits("function IssueSyncGithubAccount() {}"), ["1:github/identifier"]);
  assert.deepEqual(hits('const label = "GitHub";'), ["1:github/string"]);
  assert.deepEqual(hits("type T = DingTalkBot | GitLabRunner;"), [
    "1:dingtalk/identifier",
    "1:gitlab/identifier",
  ]);
  assert.deepEqual(hits("const larkCliPath = GITHUB_TOKEN_ENV;"), [
    "1:lark/identifier",
    "1:github/identifier",
  ]);
  assert.deepEqual(hits('const id = "feishu_project:space";'), ["1:feishu/string"]);
  assert.deepEqual(hits("const a = githubish + larkspur + gitlabs;"), []);
});

test("Rust match arms on a vendor variant are labelled match-arm", () => {
  const source = [
    "match source {",
    "    IntakeSource::Github => send_github(env).await,",
    "    IntakeSource::Feishu | IntakeSource::Team => {}",
    "    Platform::Gitlab(host) if host.is_empty() => None,",
    "}",
    "let same = account.platform == Platform::Github;",
  ].join("\n");
  assert.deepEqual(hits(source, LANG.RUST), [
    "2:github/match-arm",
    "2:github/identifier",
    "3:feishu/match-arm",
    "4:gitlab/match-arm",
    "6:github/identifier",
  ]);
});

test("plain-English and math uses of linear are not vendor names", () => {
  assert.deepEqual(hits("const y = nonlinear(x) + linearly(x);"), []);
  assert.deepEqual(hits("fn f() { linear_interpolate(a, t); non_linear(x); }", LANG.RUST), []);
  assert.deepEqual(hits("let d = linear_backoff(attempt);", LANG.RUST), []);
  assert.deepEqual(hits('const bg = "linear-gradient(90deg, red, blue)";'), []);
  assert.deepEqual(hits('const css = "transition ease-linear duration-200";'), []);
  assert.deepEqual(hits('const t = { transition: "opacity 200ms linear" };'), []);
  assert.deepEqual(hits('<motion.div transition={{ ease: "linear", duration: 1 }} />'), []);
  assert.deepEqual(hits('style.animation = "spin 1s linear infinite";'), []);
});

test("linear as a platform id or identifier is still reported", () => {
  assert.deepEqual(hits('task_source: Some("linear_issue"),', LANG.RUST), ["1:linear/string"]);
  assert.deepEqual(hits("ConnectPlatformId::Linear => x,", LANG.RUST), ["1:linear/match-arm"]);
  assert.deepEqual(hits("const linearClient = make();"), ["1:linear/identifier"]);
  assert.deepEqual(hits('const kind = { type: "linear" };'), ["1:linear/string"]);
});

test("comments, Rust doc comments and Python docstrings are not counted", () => {
  assert.deepEqual(hits("// GitHub legacy path\n/* feishu */ const a = 1;"), []);
  const rustDocs = "/// Github 回写\n//! lark\n/* gitlab /* nested */ */ fn a() {}";
  assert.deepEqual(hits(rustDocs, LANG.RUST), []);
  const py = [
    '"""Module doc: github sync."""',
    "def run():",
    '    """Pull from feishu."""',
    "    # lark comment",
    '    text = """dingtalk prompt"""',
    "    return text",
  ].join("\n");
  assert.deepEqual(hits(py, LANG.PYTHON), ["5:dingtalk/string"]);
});

test("the lexer keeps string boundaries through templates, regexes and JSX text", () => {
  assert.deepEqual(hits("const a = `x ${fn('github')} y`;"), ["1:github/string"]);
  assert.deepEqual(hits("const re = /gitlab\\.com/i;"), ["1:gitlab/string"]);
  assert.deepEqual(hits("const h = total / 2; const b = c / feishu;"), ["1:feishu/identifier"]);
  assert.deepEqual(hits("<p>Don't panic</p>\nconst x = lark;"), ["2:lark/identifier"]);
  assert.deepEqual(hits('let r = r#"say "github""#;', LANG.RUST), ["1:github/string"]);
  assert.deepEqual(hits("fn f<'a>(s: &'a str) -> Lark {}", LANG.RUST), ["1:lark/identifier"]);
  assert.deepEqual(hits("let c = 'g'; // feishu\nlet x = Lark;", LANG.RUST), ["2:lark/identifier"]);
});

test("cfg(test) items are exempt, code after them is not", () => {
  const source = [
    "#[cfg(test)]",
    "mod tests {",
    '    const A: &str = "github";',
    "}",
    'const LATE: &str = "feishu";',
  ].join("\n");
  assert.deepEqual(hits(source, LANG.RUST), ["5:feishu/string"]);
  assert.deepEqual(hits('#![cfg(test)]\nconst A: &str = "github";', LANG.RUST), []);
});

test("test files are exempt by path, business files are not", () => {
  assert.equal(isTestPath("src-tauri/src/issues/sync/github_tests.rs"), true);
  assert.equal(isTestPath("src-tauri/src/connect_hub/tests.rs"), true);
  assert.equal(isTestPath("src-tauri/src/issues/tests/exec_cap_tests.rs"), true);
  assert.equal(isTestPath("src/features/issues/list/SourceIcon.test.tsx"), true);
  assert.equal(isTestPath("src/features/issues/sync/issueSyncTestFixtures.ts"), true);
  assert.equal(isTestPath("python/app/tools/test_issue_tool.py"), true);
  assert.equal(isTestPath("src-tauri/src/issues/sync/github_cred.rs"), false);
  assert.equal(isTestPath("src/features/issues/list/sourceIconConstants.ts"), false);
  assert.equal(isTestPath("python/app/tools/issue_tool.py"), false);
});

test("vendor homes: spec data, adapters, table, catalog data, generated code, i18n", () => {
  assert.ok(vendorHome("src-tauri/src/issues/platform/table.rs"));
  assert.ok(vendorHome("src-tauri/src/issues/platform/adapters/native.rs"));
  assert.ok(vendorHome("src-tauri/src/issues/platform/specs/linear_issue.json"));
  assert.ok(vendorHome("src-tauri/src/cli/catalog/data/lark-cli.json"));
  assert.ok(vendorHome("src/generated/platformSpec.ts"));
  assert.ok(vendorHome("src/features/connect-hub/i18n/zh-CN.ts"));
  assert.equal(vendorHome("src-tauri/src/issues/platform/spec.rs"), null);
  assert.equal(vendorHome("src-tauri/src/issues/platform/table_view.rs"), null);
  assert.equal(vendorHome("src/features/issues/platformSource.ts"), null);
});

const entry = (file, pattern, count, reason = "存量") => ({ file, pattern, count, reason });
const hit = (file, vendor, line = 1) => ({ file, vendor, line, kind: KIND.STRING, text: "" });
const repeat = (times, make) => Array.from({ length: times }, (_, index) => make(index + 1));

test("allowlist entries are validated", () => {
  assert.deepEqual(parseAllowlist({ entries: [entry("a.rs", "github", 2)] }).problems, []);
  const bad = parseAllowlist({
    entries: [
      entry("a.rs", "bitbucket", 1),
      entry("a.rs", "github", 0),
      entry("a.rs", "github", 1.5),
      entry("a.rs", "feishu", 1, "  "),
      entry("", "lark", 1),
      null,
    ],
  });
  assert.equal(bad.entries.length, 0);
  assert.equal(bad.problems.length, 6);
  const dup = parseAllowlist({ entries: [entry("a.rs", "lark", 1), entry("a.rs", "lark", 2)] });
  assert.match(dup.problems[0], /duplicate entry a\.rs \[lark\]/);
  assert.match(parseAllowlist([]).problems[0], /top level/);
});

test("allowlist only shrinks: new entries and larger counts fail, smaller counts are hints", () => {
  const entries = [
    entry("a.rs", "github", 2),
    entry("b.ts", "lark", 3),
    entry("c.py", "feishu", 1),
  ];
  const found = [...repeat(3, (line) => hit("a.rs", "github", line)), hit("b.ts", "lark", 4)];
  found.push(hit("d.rs", "gitlab", 5));
  const { unlisted, exceeded, lowerable } = compareWithAllowlist(found, entries);
  assert.deepEqual(
    unlisted.map((item) => `${item.file}:${item.line}`),
    ["d.rs:5"],
  );
  const over = exceeded.map((item) => [item.file, item.pattern, item.allowed, item.actual]);
  assert.deepEqual(over, [["a.rs", "github", 2, 3]]);
  const lower = lowerable.map((item) => [item.file, item.allowed, item.actual]);
  assert.deepEqual(lower, [
    ["b.ts", 3, 1],
    ["c.py", 1, 0],
  ]);
});

test("write-allowlist lowers and drops entries but never adds or raises them", () => {
  const entries = [
    entry("a.rs", "github", 2, "keep"),
    entry("b.ts", "lark", 3),
    entry("c.py", "feishu", 1),
  ];
  const found = [...repeat(3, () => hit("a.rs", "github")), hit("b.ts", "lark")];
  found.push(hit("d.rs", "gitlab"));
  assert.deepEqual(shrinkAllowlist(entries, found), [
    entry("a.rs", "github", 2, "keep"),
    entry("b.ts", "lark", 1),
  ]);
  assert.deepEqual(seedAllowlist(found, "seed"), [
    entry("a.rs", "github", 3, "seed"),
    entry("b.ts", "lark", 1, "seed"),
    entry("d.rs", "gitlab", 1, "seed"),
  ]);
});

function writeTree(root, files) {
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body, "utf8");
  }
}

test("scan covers the issue roots and python issue* only, minus homes and tests", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-literals-"));
  try {
    writeTree(root, {
      "src-tauri/src/issues/intake/gate.rs": 'const A: &str = "github";\n',
      "src-tauri/src/issues/platform/table.rs": 'const B: &str = "feishu";\n',
      "src-tauri/src/issues/sync/mod.rs": "#[cfg(test)]\nmod helper;\n",
      "src-tauri/src/issues/sync/helper.rs": 'const C: &str = "lark";\n',
      "src-tauri/src/issues/sync/github_tests.rs": 'const D: &str = "github";\n',
      "src-tauri/src/channel/x.rs": 'const E: &str = "github";\n',
      "src/features/issues/list/a.ts": 'export const s = "gitlab";\n',
      "src/features/issues/list/a.test.ts": 'export const s = "gitlab";\n',
      "src/features/issues/list/icon.svg": "<svg>github</svg>",
      "python/app/tools/issue_tool.py": 'X = "dingtalk"\n',
      "python/app/tools/test_issue_tool.py": 'X = "dingtalk"\n',
      "python/app/tools/other_tool.py": 'X = "dingtalk"\n',
    });
    assert.ok(!candidateFiles(root).includes("python/app/tools/other_tool.py"));
    const { files, hits: found } = scanRepo(root);
    assert.equal(files, 4);
    const got = found.map((item) => `${item.file}:${item.vendor}`);
    assert.deepEqual(got, [
      "python/app/tools/issue_tool.py:dingtalk",
      "src-tauri/src/issues/intake/gate.rs:github",
      "src/features/issues/list/a.ts:gitlab",
    ]);
    assert.equal(loadAllowlist(root).missing, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the repository allowlist parses cleanly and every entry has a reason", () => {
  const { entries, problems, missing } = loadAllowlist();
  assert.equal(missing, false);
  assert.deepEqual(problems, []);
  assert.ok(entries.length > 0);
  for (const item of entries) assert.ok(item.reason.length > 0, `${item.file} has no reason`);
});
