import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  RULE,
  SCAN_ROOTS,
  checkRepo,
  findSpawnViolations,
  findTestOnlyFiles,
} from "./check-host-spawn-no-window.mjs";
import { isTestOnlyAttribute, maskRust } from "./check-host-spawn-no-window-rust.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "src-tauri/src";
const TUI = "tui/src";
const INSTALLER = "installer/src";
const site = (file, match, extra = {}) => ({
  lang: "rust",
  file,
  function: null,
  match,
  scope: "site",
  reason: "r",
  ...extra,
});
const BARE_STD =
  'fn run() {\n    let mut cmd = std::process::Command::new("git");\n    cmd.spawn();\n}\n';
const APPLIED_STD =
  'fn run() {\n    let mut cmd = std::process::Command::new("git");\n' +
  "    crate::process::no_window::apply_std(&mut cmd);\n    cmd.spawn();\n}\n";
const HELPER_BUILT =
  'fn run() {\n    crate::process::no_window::tokio_command("node").spawn();\n}\n';
const BARE_LAUNCH =
  "fn go() {\n    let options = LaunchOptions { exe, ..Default::default() };\n" +
  "    launch_in_container_with_io(&caps, &options)?;\n}\n";
const FLAGGED_LAUNCH =
  "fn go() {\n    let options = LaunchOptions {\n" +
  "        creation_flags: crate::process::no_window::windows_creation_flags(),\n" +
  "        ..Default::default()\n    };\n    launch_in_container_with_io(&caps, &options)?;\n}\n";

const label = (hit) => `${hit.file}:${hit.line}:${hit.rule}`;
const toEntries = (files) => Object.entries(files).map(([file, source]) => ({ file, source }));
const hits = (files, allowlist = []) =>
  findSpawnViolations(toEntries(files), { allowlist }).map(label);

test("Command::new paired with a no_window helper passes", () => {
  assert.deepEqual(hits({ [`${SRC}/git_bin.rs`]: APPLIED_STD }), []);
  assert.deepEqual(hits({ [`${SRC}/node.rs`]: HELPER_BUILT }), []);
  const suspended =
    "fn mcp() {\n    let mut cmd = tokio::process::Command::new(exe);\n" +
    "    crate::process::suspended::apply_tokio(&mut cmd);\n}\n";
  assert.deepEqual(hits({ [`${SRC}/mcp/launch.rs`]: suspended }), []);
});

test("a bare Command::new is reported, also when helpers cover fewer sites", () => {
  const file = `${SRC}/security/sandbox/windows_wfp/trust.rs`;
  assert.deepEqual(hits({ [file]: BARE_STD }), [`${file}:2:${RULE.BARE_COMMAND}`]);
  const twoSites = `${APPLIED_STD}fn other() {\n    tokio::process::Command::new("cmd");\n}\n`;
  assert.deepEqual(hits({ [file]: twoSites }), [
    `${file}:2:${RULE.BARE_COMMAND}`,
    `${file}:7:${RULE.BARE_COMMAND}`,
  ]);
});

test("windows separators are normalized", () => {
  const file = "src-tauri\\src\\git_ops\\hook_env.rs";
  assert.deepEqual(hits({ [file]: BARE_STD }), [
    `${SRC}/git_ops/hook_env.rs:2:${RULE.BARE_COMMAND}`,
  ]);
});

test("rappct launch without no_window flags is reported, with them it passes", () => {
  const file = `${SRC}/security/sandbox/windows_launch.rs`;
  assert.deepEqual(hits({ [file]: BARE_LAUNCH }), [`${file}:3:${RULE.LAUNCH_FLAGS}`]);
  assert.deepEqual(hits({ [file]: FLAGGED_LAUNCH }), []);
  assert.deepEqual(hits({ [file]: "use rappct::launch::launch_in_container_with_io;\n" }), []);
});

test("the plugin worker options wrapper covers the launch only inside its scope", () => {
  const definedIn = `${SRC}/plugin/process/windows_options.rs`;
  const wrapper =
    "pub(super) fn worker_launch_options() -> LaunchOptions {\n" +
    "    LaunchOptions { creation_flags: crate::process::no_window::windows_creation_flags(), ..Default::default() }\n}\n";
  const caller =
    "fn spawn() {\n    let o = launch_options::worker_launch_options();\n    launch_in_container_with_io(&c, &o)?;\n}\n";
  assert.deepEqual(
    hits({ [definedIn]: wrapper, [`${SRC}/plugin/process/windows.rs`]: caller }),
    [],
  );
  const outside = `${SRC}/security/sandbox/windows_launch.rs`;
  assert.deepEqual(hits({ [definedIn]: wrapper, [outside]: caller }), [
    `${outside}:3:${RULE.LAUNCH_FLAGS}`,
  ]);
  const unflagged = wrapper.replace("crate::process::no_window::windows_creation_flags()", "0");
  assert.deepEqual(hits({ [definedIn]: unflagged, [`${SRC}/plugin/process/windows.rs`]: caller }), [
    `${definedIn}:0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
});

test("spawn wrappers count as coverage in scope and must apply no_window themselves", () => {
  const definedIn = `${SRC}/ai_runtime/command.rs`;
  const wrapper =
    "pub(super) async fn run_command(command: &mut Command) {\n" +
    "    crate::process::no_window::apply_tokio(command);\n}\n";
  const caller = 'async fn install() {\n    run_command(Command::new(&uv).arg("sync")).await;\n}\n';
  assert.deepEqual(hits({ [definedIn]: wrapper, [`${SRC}/ai_runtime/install.rs`]: caller }), []);
  const outside = `${SRC}/forge/cli.rs`;
  assert.deepEqual(hits({ [definedIn]: wrapper, [outside]: caller }), [
    `${outside}:2:${RULE.BARE_COMMAND}`,
  ]);
  assert.deepEqual(hits({ [`${SRC}/ai_runtime/install.rs`]: caller }), [
    `${definedIn}:0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
});

test("detaching creation flags are banned outside exempt files", () => {
  const file = `${SRC}/plugin/process/windows.rs`;
  const source = "fn f() {\n    cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_CONSOLE);\n}\n";
  assert.deepEqual(hits({ [file]: source }), [`${file}:2:${RULE.DETACHING_FLAG}`]);
  assert.deepEqual(hits({ [file]: "// never DETACHED_PROCESS here\n" }), []);
});

test("a file-scope allowlist entry skips the whole file, detaching flags included", () => {
  const file = `${SRC}/update_exit_install/launch.rs`;
  const allow = [site(file, "Command::new(installer)", { scope: "file" })];
  const source =
    "fn spawn_detached() {\n    let c = Command::new(installer);\n" +
    "    c.creation_flags(DETACHED_PROCESS);\n}\n";
  assert.deepEqual(hits({ [file]: source }, allow), []);
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:2:${RULE.BARE_COMMAND}`,
    `${file}:3:${RULE.DETACHING_FLAG}`,
  ]);
});

test("allowlisted sites pass, a stale site is reported, an extra bare site still fails", () => {
  const file = `${SRC}/commands/file_manager/fs_local_ops.rs`;
  const snippets = ['Command::new("open")', "Command::new(browser)"];
  const allow = snippets.map((snippet) => site(file, snippet));
  const sites = snippets.map((snippet) => `    std::process::${snippet}.spawn();\n`).join("");
  assert.deepEqual(hits({ [file]: `fn open() {\n${sites}}\n` }, allow), []);
  const partial = `fn open() {\n    std::process::${snippets[0]}.spawn();\n}\n`;
  assert.deepEqual(hits({ [file]: partial }, allow), [`${file}:0:${RULE.EXEMPTION_STALE}`]);
  const extra = `fn open() {\n${sites}    std::process::Command::new("cmd");\n}\n`;
  assert.deepEqual(hits({ [file]: extra }, allow), [
    `${file}:${snippets.length + 2}:${RULE.BARE_COMMAND}`,
  ]);
});

test("tui/src is scanned like the host", () => {
  const file = `${TUI}/bridge.rs`;
  const source =
    "fn spawn_host() {\n    let mut c = Command::new(&exe);\n    detach(&mut c);\n}\n" +
    "fn detach(c: &mut Command) {\n    c.creation_flags(DETACHED_PROCESS);\n}\n";
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:2:${RULE.BARE_COMMAND}`,
    `${file}:6:${RULE.DETACHING_FLAG}`,
  ]);
  const hidden =
    "fn spawn_host() {\n    let mut c = Command::new(&exe);\n" +
    "    crate::no_window::apply_std(&mut c);\n}\n";
  assert.deepEqual(hits({ [file]: hidden }), []);
  const handoff = `${TUI}/term/wt_handoff.rs`;
  const wt = "pub fn try_handoff() -> bool {\n    Command::new(wt).spawn().is_ok()\n}\n";
  const allow = [site(handoff, "Command::new(wt)", { function: "try_handoff" })];
  assert.deepEqual(hits({ [handoff]: wt }, allow), []);
});

test("the sidecar hides both launch branches; dropping either apply is reported", () => {
  const file = `${SRC}/sidecar/command.rs`;
  const source = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
  const apply = "crate::process::no_window::apply_tokio(&mut c);";
  const parts = source.split(apply);
  assert.equal(parts.length - 1, 2, "each branch of build() applies no_window once");
  assert.deepEqual(hits({ [file]: source }), []);
  for (let k = 1; k < parts.length; k += 1) {
    const dropped = parts.slice(0, k).join(apply) + parts.slice(k).join(apply);
    const found = findSpawnViolations(toEntries({ [file]: dropped }), { allowlist: [] });
    assert.deepEqual(
      found.map((hit) => hit.rule),
      [RULE.BARE_COMMAND, RULE.BARE_COMMAND],
    );
  }
});

test("installer/src is scanned: helper processes hide, the app launch is allowlisted", () => {
  const file = `${INSTALLER}/run.rs`;
  const bare = "fn run() {\n    let mut child = Command::new(exe).raw_arg(args).spawn()?;\n}\n";
  assert.deepEqual(hits({ [file]: bare }), [`${file}:2:${RULE.BARE_COMMAND}`]);
  const hidden =
    "fn run() {\n    let mut command = Command::new(exe);\n" +
    "    crate::no_window::apply_std(&mut command);\n}\n";
  assert.deepEqual(hits({ [file]: hidden }), []);
  const launch = `${INSTALLER}/launch.rs`;
  const source =
    "pub fn launch() {\n    Command::new(exe).current_dir(cwd).spawn();\n}\n" +
    "fn spawn_with_parent() {\n    CreateProcessW(app, line, EXTENDED_STARTUPINFO_PRESENT);\n}\n";
  assert.deepEqual(hits({ [launch]: source }), [
    `${launch}:2:${RULE.BARE_COMMAND}`,
    `${launch}:5:${RULE.RAW_LAUNCH}`,
  ]);
  const allow = [
    site(launch, "Command::new(exe).current_dir(cwd)", { function: "launch" }),
    site(launch, "CreateProcessW(", { function: "spawn_with_parent" }),
  ];
  assert.deepEqual(hits({ [launch]: source }, allow), []);
});

test("open crate system opens must be allowlisted, imports and comments do not count", () => {
  const file = `${SRC}/security/system_open.rs`;
  const source =
    "use open::that_detached;\n// open::that(x) would go through cmd\n" +
    "fn launch_url(target: &str) {\n    open::that_detached(target)\n}\n" +
    "fn launch_path(target: &Path) {\n    open::that_detached(target)\n}\n";
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:4:${RULE.SYSTEM_OPEN}`,
    `${file}:7:${RULE.SYSTEM_OPEN}`,
  ]);
  const allow = [site(file, "open::that_detached(target)")];
  assert.deepEqual(hits({ [file]: source }, allow), []);
  const other = `${SRC}/commands/office.rs`;
  const stray = "fn f() {\n    open::with(path, app);\n}\n";
  assert.deepEqual(hits({ [other]: stray }, allow), [`${other}:2:${RULE.SYSTEM_OPEN}`]);
});

test("raw launchers: ConPTY needs the allowlist, Win32 launchers must hide", () => {
  const pty = `${SRC}/terminal/bootstrap.rs`;
  const builder = "fn build_shell_command() {\n    let cmd = CommandBuilder::new(program);\n}\n";
  assert.deepEqual(hits({ [pty]: builder }), [`${pty}:2:${RULE.RAW_LAUNCH}`]);
  assert.deepEqual(hits({ [pty]: builder }, [site(pty, "CommandBuilder::new(program)")]), []);
  const edge = `${SRC}/agent_browser/edge/launcher.rs`;
  const imported =
    "use windows_sys::Win32::System::Threading::{\n    CreateProcessW, CREATE_NO_WINDOW,\n};\n";
  const bare = `${imported}fn go() {\n    CreateProcessW(exe, line, CREATE_SUSPENDED);\n}\n`;
  assert.deepEqual(hits({ [edge]: bare }), [`${edge}:5:${RULE.RAW_LAUNCH}`]);
  const hidden = bare.replace("CREATE_SUSPENDED", "CREATE_NO_WINDOW | CREATE_SUSPENDED");
  assert.deepEqual(hits({ [edge]: hidden }), []);
  const wfp = `${SRC}/security/sandbox/windows_wfp.rs`;
  const shown =
    "fn up() {\n    let info = I { nShow: SW_SHOW };\n    ShellExecuteExW(&mut info);\n}\n";
  assert.deepEqual(hits({ [wfp]: shown }), [`${wfp}:3:${RULE.RAW_LAUNCH}`]);
  assert.deepEqual(hits({ [wfp]: shown.replace("SW_SHOW", "SW_HIDE") }), []);
});

test("comments and string literals do not count as call sites", () => {
  const file = `${SRC}/security/server/exec_cap_route_tables/table.rs`;
  const source =
    '// Command::new("x") in a comment\n/* launch_in_container(a) */\n' +
    'const PATTERN: &str = "Command::new(";\nconst RAW: &str = r#"Command::new("x")"#;\n' +
    "const CH: char = '\"'; fn f<'a>(s: &'a str) {}\n";
  assert.deepEqual(hits({ [file]: source }), []);
  const masked = maskRust(source);
  assert.equal(masked.length, source.length);
  assert.equal(masked.split("\n").length, source.split("\n").length);
});

test("cfg(test) items inside a file are not checked, cfg(any(test, ..)) still is", () => {
  const file = `${SRC}/sidecar/auth.rs`;
  const gated =
    "pub fn apply() {}\n#[cfg(test)]\nmod tests {\n" +
    '    fn t() { std::process::Command::new("x"); }\n}\n' +
    '#[cfg(all(test, windows))]\nfn w() { std::process::Command::new("y"); }\n';
  assert.deepEqual(hits({ [file]: gated }), []);
  const anyGate =
    '#[cfg(any(test, feature = "e2e"))]\nfn e() { std::process::Command::new("z"); }\n';
  assert.deepEqual(hits({ [file]: anyGate }), [`${file}:2:${RULE.BARE_COMMAND}`]);
  assert.equal(isTestOnlyAttribute("#[cfg(test)]"), true);
  assert.equal(isTestOnlyAttribute("#[cfg(all(windows, test))]"), true);
  assert.equal(isTestOnlyAttribute("#[cfg(not(test))]"), false);
  assert.equal(isTestOnlyAttribute("#[cfg(any(test, debug_assertions))]"), false);
});

test("modules declared only behind cfg(test) are test-only, transitively and via #[path]", () => {
  const files = {
    [`${SRC}/mcp/mod.rs`]: "pub mod client;\n#[cfg(all(test, windows))]\nmod smoke_support;\n",
    [`${SRC}/mcp/client.rs`]: APPLIED_STD,
    [`${SRC}/mcp/smoke_support.rs`]: `mod nested;\n${BARE_STD}`,
    [`${SRC}/mcp/smoke_support/nested.rs`]: BARE_STD,
    [`${SRC}/plugin/process/windows.rs`]:
      '#[cfg(test)]\n#[path = "windows_fixture.rs"]\nmod fixture;\n',
    [`${SRC}/plugin/process/windows_fixture.rs`]: BARE_STD,
    [`${SRC}/crash/probe.rs`]: `#![cfg(test)]\n${BARE_STD}`,
    [`${SRC}/plugin/manager_tests.rs`]: BARE_STD,
  };
  assert.deepEqual(hits(files), []);
  const entries = Object.entries(files).map(([file, source]) => ({ file, source }));
  assert.deepEqual(findTestOnlyFiles(entries), [
    `${SRC}/crash/probe.rs`,
    `${SRC}/mcp/smoke_support.rs`,
    `${SRC}/mcp/smoke_support/nested.rs`,
    `${SRC}/plugin/manager_tests.rs`,
    `${SRC}/plugin/process/windows_fixture.rs`,
  ]);
});

// 只清理本测试 mkdtemp 建出的夹具目录。
const fixtureRoots = [];
after(() => {
  for (const dir of fixtureRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function makeFixture(files, roots = SCAN_ROOTS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-spawn-no-window-"));
  fixtureRoots.push(root);
  for (const dir of roots) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const [file, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), source);
  }
  return root;
}

test("checkRepo walks the scan root and reads only .rs files", () => {
  const root = makeFixture({
    [`${SRC}/ok.rs`]: APPLIED_STD,
    [`${SRC}/deep/bad.rs`]: BARE_STD,
    [`${SRC}/notes.md`]: BARE_STD,
  });
  const got = checkRepo(root, { allowlist: [] }).violations.map(label);
  assert.deepEqual(got, [`${SRC}/deep/bad.rs:2:${RULE.BARE_COMMAND}`]);
});

test("a missing scan root fails instead of passing silently", () => {
  const root = makeFixture({}, []);
  assert.deepEqual(
    checkRepo(root, { allowlist: [] }).violations.map(label),
    SCAN_ROOTS.map((dir) => `${dir}:0:${RULE.MISSING_ROOT}`),
  );
});

test("checkRepo reports an unreadable allowlist and allowlisted files that are gone", () => {
  const root = makeFixture({ [`${SRC}/ok.rs`]: APPLIED_STD });
  const got = checkRepo(root).violations.map((hit) => hit.rule);
  assert.deepEqual(got, [RULE.ALLOWLIST_INVALID]);
  const gone = [site(`${SRC}/removed.rs`, "Command::new(x)")];
  assert.deepEqual(checkRepo(root, { allowlist: gone }).violations.map(label), [
    `${SRC}/removed.rs:0:${RULE.EXEMPTION_STALE}`,
  ]);
});

test("the repository passes", () => {
  assert.deepEqual(checkRepo().violations, []);
});
