import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHECK_NAME,
  CLIPPY_ARGS,
  ITEM_MAX,
  LEDGER_FILE,
  NO_FILE,
  compareWithLedger,
  itemOf,
  ledgerIssues,
  lowerBlockedBy,
  loweredLedger,
  notLoweredBecause,
  packageName,
  parseArgs,
  readDiagnostics,
  runClippyLedgerCheck,
} from "./check-clippy-ledger.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP_ID = "path+file:///src/src-tauri#agent-desktop@0.4.5";
const RUSTC = "rustc 1.94.1 (e408947bf 2026-03-25)";
const OTHER_RUSTC = "rustc 1.95.0 (0000000 2026-05-01)";
const SCRIPT_FILE = "scripts/linux/check-clippy-ledger.mjs";
const MISSING_OUTPUT = "no-such-clippy-output.jsonl";
const FINISHED = JSON.stringify({ reason: "build-finished", success: true });
const UNUSED_FN = "fn unused_thing() {}";

/** 一处标出来的源码：from、to 是编译器给的列号（从 1 起，to 不含）。 */
function span({ file = "src/a.rs", line = 10, lines = [UNUSED_FN], from = 4, to = 16 } = {}) {
  const text = lines.map((source, index) => ({
    text: source,
    highlight_start: index === 0 ? from : 1,
    highlight_end: index === lines.length - 1 ? to : source.length + 1,
  }));
  return { file_name: file, line_start: line, column_start: from, is_primary: true, text };
}

function diagnostic({ level = "warning", lint = "dead_code", message = "never used", spans, pkg }) {
  const code = lint ? { code: lint } : null;
  const body = { level, message, code, spans: spans ?? [span()] };
  return JSON.stringify({ reason: "compiler-message", package_id: pkg ?? APP_ID, message: body });
}

const output = (...lines) => [...lines, FINISHED].join("\n");
const entry = (item, count = 1, file = "src/a.rs") => ({
  package: "agent-desktop",
  lint: "dead_code",
  file,
  item,
  count,
});
const ledgerOf = (...entries) => ({ toolchain: { rustc: RUSTC }, entries });

test("包名：cargo 的新旧几种写法都认得", () => {
  assert.equal(packageName(APP_ID), "agent-desktop");
  assert.equal(packageName("path+file:///src/src-tauri/vendor/tao#0.34.0"), "tao");
  assert.equal(
    packageName("registry+https://github.com/rust-lang/crates.io-index#serde@1.0.2"),
    "serde",
  );
  assert.equal(packageName("tao 0.34.0 (path+file:///src/src-tauri/vendor/tao)"), "tao");
});

test("项名取标出来的那一段；库和库的测试构建各报一遍只算一处", () => {
  const got = readDiagnostics(output(diagnostic({}), diagnostic({})));
  assert.deepEqual(got.entries, [entry("unused_thing")]);
  assert.equal(got.finished, true);
  assert.deepEqual(got.errors, []);
});

test("同一个键落在两处：count 是 2；行号变了键不变", () => {
  const twice = output(diagnostic({}), diagnostic({ spans: [span({ line: 80 })] }));
  assert.deepEqual(readDiagnostics(twice).entries, [entry("unused_thing", 2)]);
  const moved = output(diagnostic({ spans: [span({ line: 11 })] }));
  assert.deepEqual(readDiagnostics(moved).entries, [entry("unused_thing")]);
});

test("跨行的只取第一行，连续空白并成一个空格", () => {
  const lines = ["    pub fn  spread(\tover: u8,", "        lines: u8,", "    ) {}"];
  const wide = span({ lines, from: 5, to: 9 });
  assert.equal(itemOf(wide), "pub fn spread( over: u8,");
});

test(`超过 ${ITEM_MAX} 个字符的项名截断`, () => {
  const long = `const ${"X".repeat(300)}: u8 = 0;`;
  const item = itemOf(span({ lines: [long], from: 7, to: 307 }));
  assert.equal(item, "X".repeat(ITEM_MAX));
});

test("宏里报出来的告警记在源码里写宏的那一处", () => {
  const inside = span({
    file: "/rustc/abc/library/core/src/macros/mod.rs",
    lines: ["$x"],
    from: 1,
    to: 3,
  });
  inside.expansion = {
    span: span({ file: "src/b.rs", lines: ["make!(thing);"], from: 1, to: 13 }),
  };
  const got = readDiagnostics(output(diagnostic({ spans: [inside] })));
  assert.deepEqual(got.entries, [entry("make!(thing)", 1, "src/b.rs")]);
});

test("编译器收尾的「N warnings emitted」不算告警；别的没标位置的告警照记", () => {
  const summary = diagnostic({ lint: null, message: "56 warnings emitted", spans: [] });
  assert.deepEqual(readDiagnostics(output(summary)).entries, []);
  const bare = diagnostic({ lint: null, message: "something odd\nmore", spans: [] });
  const [only] = readDiagnostics(output(bare)).entries;
  assert.equal(only.file, NO_FILE);
  assert.equal(only.item, "something odd");
});

test("Windows 写法的路径记成正斜杠", () => {
  const got = readDiagnostics(output(diagnostic({ spans: [span({ file: "src\\win\\a.rs" })] })));
  assert.equal(got.entries[0].file, "src/win/a.rs");
});

test("和账本一样：通过", () => {
  const result = runClippyLedgerCheck({
    ledger: ledgerOf(entry("unused_thing")),
    clippyOutput: output(diagnostic({})),
    rustcVersion: RUSTC,
  });
  assert.equal(result.exitCode, CHECK_EXIT.OK);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lowered, undefined);
});

test("比账本多：红，多出来的那条列出来", () => {
  const other = span({ lines: ["static OTHER: u8 = 0;"], from: 8, to: 13 });
  const result = runClippyLedgerCheck({
    ledger: ledgerOf(entry("unused_thing")),
    clippyOutput: output(diagnostic({}), diagnostic({ spans: [other] })),
    rustcVersion: RUSTC,
  });
  assert.equal(result.exitCode, CHECK_EXIT.FAILED);
  assert.ok(
    result.lines.some((line) => line.includes("+ agent-desktop | dead_code | src/a.rs | OTHER")),
  );
  assert.equal(result.lowered, undefined);
});

test("同一个键下处数比账本多：也是红", () => {
  const twice = output(diagnostic({}), diagnostic({ spans: [span({ line: 80 })] }));
  const { extra } = compareWithLedger([entry("unused_thing")], readDiagnostics(twice).entries);
  assert.deepEqual(extra, [{ ...entry("unused_thing", 2), ledger: 1 }]);
});

test("比账本少：通过，只提示，并给出调低以后的账本", () => {
  const ledger = ledgerOf(entry("unused_thing", 2), entry("gone"));
  const result = runClippyLedgerCheck({
    ledger,
    clippyOutput: output(diagnostic({})),
    rustcVersion: RUSTC,
  });
  assert.equal(result.exitCode, CHECK_EXIT.OK);
  assert.ok(result.lines.some((line) => line.includes("少 2 处")));
  assert.deepEqual(result.lowered, ledgerOf(entry("unused_thing")));
});

test("调低只会调低和删条目：这次新冒出来的不会被写进账本", () => {
  const now = [entry("unused_thing", 5), entry("brand_new")];
  const lowered = loweredLedger(ledgerOf(entry("unused_thing", 2), entry("gone")), now);
  assert.deepEqual(lowered.entries, [entry("unused_thing", 2)]);
});

test("clippy 报了错：红，哪怕告警和账本一样", () => {
  const broken = diagnostic({ level: "error", lint: "E0425", message: "cannot find value `x`" });
  const result = runClippyLedgerCheck({
    ledger: ledgerOf(entry("unused_thing")),
    clippyOutput: output(diagnostic({}), broken),
    rustcVersion: RUSTC,
  });
  assert.equal(result.exitCode, CHECK_EXIT.FAILED);
  assert.ok(result.lines.some((line) => line.includes("cannot find value `x` @ src/a.rs")));
});

test("没跑完：红，哪怕一条告警都没有；也不给调低的账本", () => {
  const ledger = ledgerOf(entry("unused_thing"));
  for (const clippyOutput of ["", JSON.stringify({ reason: "build-finished", success: false })]) {
    const result = runClippyLedgerCheck({ ledger, clippyOutput, rustcVersion: RUSTC });
    assert.equal(result.exitCode, CHECK_EXIT.FAILED);
    assert.ok(result.lines.some((line) => line.includes("没跑完")));
    assert.equal(result.lowered, undefined);
  }
});

test("写到一半断掉的一行：记下来，不当成没有告警", () => {
  const cut = `${diagnostic({})}\n${diagnostic({}).slice(0, 40)}`;
  assert.equal(readDiagnostics(cut).unparsed, 1);
  assert.equal(readDiagnostics(cut).finished, null);
});

test("工具链和账本记的不一样：打一行提示，结果不变", () => {
  const args = { ledger: ledgerOf(entry("unused_thing")), clippyOutput: output(diagnostic({})) };
  const other = runClippyLedgerCheck({ ...args, rustcVersion: OTHER_RUSTC });
  assert.equal(other.exitCode, CHECK_EXIT.OK);
  assert.ok(other.lines.some((line) => line.includes("rustc 1.95.0") && line.includes(RUSTC)));
  const unknown = runClippyLedgerCheck({ ...args, rustcVersion: null });
  assert.equal(unknown.exitCode, CHECK_EXIT.OK);
  assert.ok(unknown.lines.some((line) => line.includes("不知道这次是哪个工具链")));
});

test("账本手改坏了（缺项、count 不对、重复）：红，说是哪一条", () => {
  const bad = ledgerOf(
    entry("a"),
    entry("a"),
    { ...entry("b"), count: 0 },
    { ...entry("c"), lint: "" },
  );
  assert.equal(ledgerIssues(bad).length, 3);
  const result = runClippyLedgerCheck({ ledger: bad, clippyOutput: output(), rustcVersion: RUSTC });
  assert.equal(result.exitCode, CHECK_EXIT.FAILED);
  assert.deepEqual(ledgerIssues({}), ["账本里没有 entries 数组"]);
});

test("调低要工具链和账本记的是同一个：不一样、取不到、账本没记，都不写并说原因", () => {
  const ledger = ledgerOf(entry("unused_thing", 2));
  const checked = (rustcVersion) => {
    const result = runClippyLedgerCheck({
      ledger,
      clippyOutput: output(diagnostic({})),
      rustcVersion,
    });
    // 比的结果不受工具链影响：照样通过、照样算出调低以后的账本，只是不写。
    assert.equal(result.exitCode, CHECK_EXIT.OK);
    assert.deepEqual(result.lowered, ledgerOf(entry("unused_thing")));
    return notLoweredBecause({ ...result, ledger, rustcVersion });
  };
  assert.equal(checked(RUSTC), null);
  assert.ok(checked(OTHER_RUSTC).includes(RUSTC) && checked(OTHER_RUSTC).includes(OTHER_RUSTC));
  assert.ok(checked(OTHER_RUSTC).includes("toolchain.rustc"));
  assert.ok(checked(null).includes("取不到"));
  assert.ok(lowerBlockedBy({ entries: [] }, RUSTC).includes("没记"));
});

test("有红、没有变少：给了 --write-lower 也不写，原因先说这两样", () => {
  const ledger = ledgerOf(entry("unused_thing"));
  const same = runClippyLedgerCheck({
    ledger,
    clippyOutput: output(diagnostic({})),
    rustcVersion: RUSTC,
  });
  assert.equal(notLoweredBecause({ ...same, ledger, rustcVersion: RUSTC }), "没有变少的");
  const red = runClippyLedgerCheck({ ledger, clippyOutput: "", rustcVersion: OTHER_RUSTC });
  assert.equal(notLoweredBecause({ ...red, ledger, rustcVersion: OTHER_RUSTC }), "有红的时候不调");
});

test("参数：认得三个开关，别的一律不认", () => {
  assert.deepEqual(parseArgs([]), { from: null, rustcVersion: null, writeLower: false });
  assert.deepEqual(parseArgs(["--from", "x.jsonl", "--rustc-version", RUSTC]), {
    from: "x.jsonl",
    rustcVersion: RUSTC,
    writeLower: false,
  });
  assert.deepEqual(parseArgs(["--write-lower"]), {
    from: null,
    rustcVersion: null,
    writeLower: true,
  });
  assert.equal(parseArgs(["--add"]), null);
  assert.equal(parseArgs(["--from"]), null);
});

test("--write-lower 不能和 --from 同用：别处跑出来的输出只比不写，谁先谁后都按用法错误", () => {
  assert.equal(parseArgs(["--from", "x.jsonl", "--write-lower"]), null);
  assert.equal(parseArgs(["--write-lower", "--from", "x.jsonl"]), null);
  assert.equal(parseArgs(["--write-lower", "--from", "x.jsonl", "--rustc-version", RUSTC]), null);
  // 真起一次脚本：在读账本、读那份输出之前就退了（文件名是不存在的），账本一个字节不动。
  const ledgerPath = path.join(DESKTOP_ROOT, LEDGER_FILE);
  const before = fs.readFileSync(ledgerPath);
  const run = spawnSync(
    process.execPath,
    [path.join(DESKTOP_ROOT, SCRIPT_FILE), "--from", MISSING_OUTPUT, "--write-lower"],
    { cwd: DESKTOP_ROOT, encoding: "utf-8" },
  );
  assert.equal(run.status, CHECK_EXIT.USAGE);
  assert.ok(run.stderr.includes("--write-lower 不能和 --from 同用"));
  assert.ok(before.equals(fs.readFileSync(ledgerPath)));
});

test("仓库里的账本：格式对，记了工具链和命令，路径都是仓库里的相对路径", () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, LEDGER_FILE), "utf-8"));
  assert.deepEqual(ledgerIssues(ledger), []);
  assert.match(ledger.toolchain.rustc, /^rustc \d+\.\d+\.\d+ \(/);
  assert.equal(ledger.command, `cargo ${CLIPPY_ARGS.join(" ")}`);
  for (const { file } of ledger.entries) {
    assert.ok(
      !file.includes("\\") && !path.posix.isAbsolute(file) && !/^[A-Za-z]:/.test(file),
      file,
    );
  }
});

test("npm 脚本名带 linux，而且没有接进 check:all（那是 Windows 上跑的）", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8"));
  assert.ok(CHECK_NAME.includes("linux"));
  assert.equal(scripts[CHECK_NAME], "node scripts/linux/check-clippy-ledger.mjs");
  assert.ok(!scripts["check:all"].includes(CHECK_NAME));
});
