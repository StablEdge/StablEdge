import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import crypto from "node:crypto";

import {
  archiveArgs,
  distName,
  externalBins,
  ownExecutables,
  parseDistArgs,
  readmeText,
  resourceEntries,
  sha256FileSync,
  ZIP_DEFLATE,
  ZIP_DEFLATE_ARGS,
  ZIP_STORE,
  ZIP_STORE_ARGS,
  zipCompression,
} from "./tui-dist-lib.mjs";

const DEFAULTS = { targetDir: "T", runtimeFrom: "R", out: "O" };
const CONF = {
  version: "0.4.6",
  bundle: {
    externalBin: ["binaries/agent-sidecar", "binaries/channel-connector"],
    resources: { "resources/python/": "python/", "../version_content/": "version_content/" },
  },
};

test("names follow stabledge-tui-<version>-windows-x64", () => {
  assert.equal(distName("0.4.6", "win32", "x64"), "stabledge-tui-0.4.6-windows-x64");
  assert.equal(distName("0.4.6", "darwin", "arm64"), "stabledge-tui-0.4.6-macos-arm64");
});

test("defaults are an internal test build: store, no signing, build first", () => {
  const options = parseDistArgs([], DEFAULTS);
  assert.deepEqual(options, {
    ...DEFAULTS,
    release: false,
    store: false,
    noSign: false,
    skipBuild: false,
  });
  assert.equal(zipCompression(options), ZIP_STORE);
});

test("--release implies --skip-build so the installer build is reused", () => {
  const options = parseDistArgs(["--release", "--runtime-from", "main/src-tauri"], DEFAULTS);
  assert.equal(options.release, true);
  assert.equal(options.skipBuild, true);
  assert.equal(options.runtimeFrom, path.resolve("main/src-tauri"));
  assert.equal(parseDistArgs(["--skip-build"], DEFAULTS).skipBuild, true);
  assert.equal(parseDistArgs(["--release", "--no-sign"], DEFAULTS).noSign, true);
});

test("--release alone is the deflated official build", () => {
  const options = parseDistArgs(["--release"], DEFAULTS);
  assert.equal(options.store, false);
  assert.equal(options.noSign, false);
  assert.equal(zipCompression(options), ZIP_DEFLATE);
});

test("--release --store keeps the release path (reuse build, sign) but stores the zip", () => {
  for (const argv of [
    ["--release", "--store"],
    ["--store", "--release"],
  ]) {
    const options = parseDistArgs(argv, DEFAULTS);
    assert.equal(options.release, true);
    assert.equal(options.store, true);
    assert.equal(options.skipBuild, true);
    assert.equal(options.noSign, false);
    assert.equal(zipCompression(options), ZIP_STORE);
  }
});

test("--store without --release is rejected", () => {
  assert.throws(() => parseDistArgs(["--store"], DEFAULTS), /--store 只能和 --release 一起用/);
  assert.throws(
    () => parseDistArgs(["--store", "--skip-build"], DEFAULTS),
    /--store 只能和 --release 一起用/,
  );
});

test("unknown flags and missing values are rejected", () => {
  assert.throws(() => parseDistArgs(["--compress-harder"], DEFAULTS), /未知参数/);
  assert.throws(() => parseDistArgs(["--out"], DEFAULTS), /缺值/);
});

test("release zips use deflate, test zips use store", () => {
  const base = { archivePath: "a.zip", parent: "p", name: "n" };
  const release = archiveArgs({ ...base, platform: "win32", release: true });
  const internal = archiveArgs({ ...base, platform: "win32", release: false });
  const preview = archiveArgs({ ...base, platform: "win32", release: true, store: true });
  assert.deepEqual(release, ["-c", ...ZIP_DEFLATE_ARGS, "-f", "a.zip", "-C", "p", "n"]);
  assert.deepEqual(internal, ["-c", ...ZIP_STORE_ARGS, "-f", "a.zip", "-C", "p", "n"]);
  assert.deepEqual(preview, ["-c", ...ZIP_STORE_ARGS, "-f", "a.zip", "-C", "p", "n"]);
  assert.deepEqual(archiveArgs({ ...base, platform: "linux", release: true }), [
    "-cf",
    "a.zip",
    "-C",
    "p",
    "n",
  ]);
});

test("runtime layout mirrors tauri.conf.json", () => {
  const bins = externalBins(CONF, "R", "x86_64-pc-windows-msvc", "win32");
  assert.deepEqual(
    bins.map((bin) => bin.to),
    ["agent-sidecar.exe", "channel-connector.exe"],
  );
  assert.equal(bins[0].from, path.join("R", "binaries/agent-sidecar-x86_64-pc-windows-msvc.exe"));
  assert.deepEqual(
    resourceEntries(CONF, "R").map((entry) => entry.to),
    ["python/", "version_content/"],
  );
});

test("own executables: the TUI and the host may be signed by the script, sidecars only by the bundler", () => {
  assert.deepEqual(ownExecutables(CONF, "win32"), [
    { rel: "stabledge-tui.exe", signedBy: "script" },
    { rel: "stabledge-host.exe", signedBy: "script" },
    { rel: "agent-sidecar.exe", signedBy: "bundler" },
    { rel: "channel-connector.exe", signedBy: "bundler" },
  ]);
});

test("sha256 matches node's one-shot hash", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tui-dist-test-"));
  try {
    const file = path.join(dir, "a.bin");
    const body = crypto.randomBytes(100_000);
    fs.writeFileSync(file, body);
    assert.equal(sha256FileSync(file), crypto.createHash("sha256").update(body).digest("hex"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the readme mentions the self-check", () => {
  assert.match(readmeText("0.4.6", "win32"), /stabledge-tui\.exe --self-check/);
});

// 方案 C 第 2 步：纯终端宿主 stabledge-host 进包。
import {
  APP_VERSION_ENV,
  clientBinaryPath,
  clientBuildArgs,
  clientBuildEnv,
  HOST_BIN_NAME,
  hostBinaryPath,
  hostBuildArgs,
  TERMINAL_EXCLUDED_RESOURCE_PREFIXES,
  TERMINAL_ONLY_RESOURCES,
  TERMINAL_ONLY_RESOURCE_PLATFORMS,
  terminalResourceEntries,
} from "./tui-dist-lib.mjs";

test("the readme is the 11-29 draft: background host, --stop-host, upgrade note", () => {
  const text = readmeText("0.4.6", "win32");
  const lines = text.split("\n");
  assert.equal(lines[0], "StablEdge 终端版 0.4.6");
  assert.equal(lines[2], "运行：stabledge-tui.exe（在终端里启动）。");
  assert.match(text, /自动在后台启动 stabledge-host。/);
  assert.match(text, /在任务管理器里结束 stabledge-host\.exe/);
  assert.match(
    text,
    /覆盖升级或删除这个文件夹之前，先运行 stabledge-tui --stop-host。否则 stabledge-host\.exe/,
  );
  assert.ok(text.endsWith("\n"));
  // 草稿里的定稿备注和「以下不进 readme」部分不进包。
  assert.doesNotMatch(text, /定稿|督导|以下不进 readme|发版说明/);
  const linux = readmeText("0.4.6", "linux");
  assert.doesNotMatch(linux, /\.exe/);
  assert.match(linux, /结束 stabledge-host，/);
});

test("the windows readme tells how to turn autostart on and clean it up by hand (N22)", () => {
  const text = readmeText("0.4.6", "win32");
  assert.match(text, /\/settings autostart on/);
  assert.match(text, /stabledge-host\.exe --unregister/);
  const cleanup = String.raw`reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run"`;
  assert.ok(text.includes(`${cleanup} /v StablEdgeTerminalHost /f`));
  assert.ok(text.endsWith("\n"));
  assert.doesNotMatch(readmeText("0.4.6", "linux"), /autostart|--unregister/);
});

test("the host is built without default features into its own target subdir", () => {
  assert.equal(HOST_BIN_NAME, "stabledge-host");
  assert.equal(
    hostBinaryPath("T", "win32"),
    path.join("T", "no-gui", "release", "stabledge-host.exe"),
  );
  assert.equal(hostBinaryPath("T", "linux"), path.join("T", "no-gui", "release", "stabledge-host"));
  const args = hostBuildArgs("T");
  assert.ok(args.includes("--no-default-features"));
  // Q-296：宿主 bin 的 required-features，不带就编不出来。
  assert.equal(args[args.indexOf("--features") + 1], "terminal-host");
  assert.deepEqual(args.slice(args.indexOf("--bin"), args.indexOf("--bin") + 2), [
    "--bin",
    "stabledge-host",
  ]);
  assert.equal(args[args.indexOf("--target-dir") + 1], path.join("T", "no-gui"));
  assert.ok(args.includes("--release"));
});

test("the client is built from the tui manifest with client-bin into its own target subdir", () => {
  assert.equal(
    clientBinaryPath("T", "win32"),
    path.join("T", "tui-client", "release", "stabledge-tui.exe"),
  );
  assert.equal(
    clientBinaryPath("T", "linux"),
    path.join("T", "tui-client", "release", "stabledge-tui"),
  );
  const args = clientBuildArgs("T");
  assert.equal(args[args.indexOf("--manifest-path") + 1], "tui/Cargo.toml");
  assert.equal(args[args.indexOf("--features") + 1], "client-bin");
  assert.equal(args[args.indexOf("--bin") + 1], "stabledge-tui");
  assert.equal(args[args.indexOf("--target-dir") + 1], path.join("T", "tui-client"));
  assert.ok(args.includes("--release"));
  assert.ok(!args.includes("src-tauri/Cargo.toml"));
  const env = clientBuildEnv("0.4.6", { KEEP: "1" });
  assert.deepEqual(env, { KEEP: "1", [APP_VERSION_ENV]: "0.4.6" });
  assert.equal(APP_VERSION_ENV, "STABLEDGE_APP_VERSION");
});

test("terminal packages leave out the pc-control plugin resources", () => {
  const conf = {
    bundle: {
      resources: {
        "resources/python/": "python/",
        "../plugin/com.stabledge.pc-control/plugin.json":
          "builtin-plugins/com.stabledge.pc-control/plugin.json",
        "../plugin/com.stabledge.pc-control/payload/":
          "builtin-plugins/com.stabledge.pc-control/payload/",
      },
    },
  };
  assert.deepEqual(TERMINAL_EXCLUDED_RESOURCE_PREFIXES, [
    "builtin-plugins/com.stabledge.pc-control/",
    "builtin-plugins/com.stabledge.se-office/",
    "builtin-plugins/com.stabledge.mail-assistant/",
  ]);
  assert.deepEqual(
    terminalResourceEntries(conf, "R", "win32").map((entry) => entry.to),
    ["python/", "wt/"],
  );
  assert.deepEqual(
    terminalResourceEntries(CONF, "R", "win32").map((entry) => entry.to),
    ["python/", "version_content/", "wt/"],
  );
});

test("Q-296: the bundled Windows Terminal goes only into the terminal package", () => {
  assert.deepEqual({ ...TERMINAL_ONLY_RESOURCES }, { "resources/wt/": "wt/" });
  const wt = terminalResourceEntries({ bundle: { resources: {} } }, "R", "win32");
  assert.deepEqual(wt, [{ from: path.join("R", "resources/wt/"), to: "wt/" }]);
  // tauri.conf 还带着同目标的旧映射时不重复加。
  const legacy = { bundle: { resources: { "resources/wt/": "wt/" } } };
  assert.deepEqual(
    terminalResourceEntries(legacy, "R", "win32").map((entry) => entry.to),
    ["wt/"],
  );
});

test("Q-296: only the Windows terminal package adds the bundled Windows Terminal", () => {
  assert.deepEqual([...TERMINAL_ONLY_RESOURCE_PLATFORMS], ["win32"]);
  const conf = { bundle: { resources: { "resources/python/": "python/" } } };
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(
      terminalResourceEntries(conf, "R", platform).map((entry) => entry.to),
      ["python/"],
      platform,
    );
  }
  assert.deepEqual(
    terminalResourceEntries(conf, "R", "win32").map((entry) => entry.to),
    ["python/", "wt/"],
  );
});

test("the real tauri.conf.json still lists pc-control, so the filter has something to drop", () => {
  const confPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "src-tauri",
    "tauri.conf.json",
  );
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
  const all = resourceEntries(conf, "R").length;
  const kept = terminalResourceEntries(conf, "R", "win32");
  assert.ok(kept.length < all);
  assert.ok(
    kept.every(({ to }) =>
      TERMINAL_EXCLUDED_RESOURCE_PREFIXES.every((prefix) => !to.startsWith(prefix)),
    ),
  );
  // Q-296：图形版的 tauri.conf 不带 wt/，纯终端包照旧带。
  assert.ok(resourceEntries(conf, "R").every(({ to }) => to !== "wt/"));
  assert.ok(kept.some(({ to }) => to === "wt/"));
});

// 纯终端 zip 标记文件（与 src-tauri/src/install_source.rs 的 TERMINAL_ZIP_MARKER 对应）。
// 单独一条 import 放在这里，免得和别的分支改上面的 import 块撞车。
import { fileURLToPath } from "node:url";
import { markerFiles, TERMINAL_ZIP_MARKER } from "./tui-dist-lib.mjs";

const HOST_SOURCE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src-tauri",
  "src",
  "install_source.rs",
);

test("the Windows zip carries the terminal-zip marker next to the exe", () => {
  assert.equal(TERMINAL_ZIP_MARKER, ".stabledge-terminal-zip");
  const files = markerFiles("win32");
  assert.deepEqual(
    files.map((file) => file.name),
    [TERMINAL_ZIP_MARKER],
  );
  assert.ok(files.every((file) => !file.name.includes("/") && !file.name.includes("\\")));
  assert.ok(files.every((file) => file.text.length > 0));
});

test("the host source names the same marker file", () => {
  const source = fs.readFileSync(HOST_SOURCE, "utf8");
  assert.ok(source.includes(`TERMINAL_ZIP_MARKER: &str = "${TERMINAL_ZIP_MARKER}"`));
});

test("non-Windows archives carry no marker (hosts only look for it on Windows)", () => {
  assert.deepEqual(markerFiles("linux"), []);
  assert.deepEqual(markerFiles("darwin"), []);
});
