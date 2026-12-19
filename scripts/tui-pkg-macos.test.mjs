// mac 纯终端 PKG 的纯逻辑（mac 分支 §63）：node --test scripts/tui-pkg-macos.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BIN_DIR,
  codesignArgs,
  INSTALL_DIR,
  keepsExistingSignature,
  macTerminalEntries,
  mergePatch,
  PKG_IDENTIFIER,
  pkgName,
  preinstallScript,
  readmeText,
  signingOrder,
  UNINSTALL_NAME,
  uninstallScript,
  wrapperScript,
} from "./tui-pkg-macos-lib.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const readConf = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri", name), "utf-8"));

test("merge patch: null 删键、对象递归合并、数组整体替换", () => {
  const merged = mergePatch(
    { a: 1, b: { c: 2, d: 3 }, e: [1, 2] },
    { a: null, b: { c: null, x: 9 }, e: [3] },
  );
  assert.deepEqual(merged, { b: { d: 3, x: 9 }, e: [3] });
});

test("mac 清单：用 mac 版 ripgrep/ffmpeg/git 配置，不带任何电脑控制插件", () => {
  const conf = mergePatch(readConf("tauri.conf.json"), readConf("tauri.macos.conf.json"));
  const entries = macTerminalEntries(conf, "/rt", "aarch64-apple-darwin");
  const targets = entries.map((e) => e.to);
  assert.ok(targets.includes("agent-sidecar"));
  assert.ok(targets.includes("channel-connector"));
  assert.ok(entries.some((e) => e.from === "/rt/binaries/agent-sidecar-aarch64-apple-darwin"));
  assert.ok(entries.some((e) => e.to === "ripgrep/" && e.from.endsWith("ripgrep-macos/")));
  assert.ok(entries.some((e) => e.to === "ffmpeg/" && e.from.endsWith("ffmpeg-macos/")));
  assert.ok(targets.includes("git-macos/"));
  assert.ok(targets.includes("python/"));
  assert.ok(
    !targets.some((t) => t.startsWith("builtin-plugins/com.stabledge.pc-control")),
    targets.join(","),
  );
  assert.ok(!targets.some((t) => t.startsWith("wt/")));
  assert.equal(new Set(targets).size, targets.length, "目标不重复");
});

test("包名与 Windows 同一规则", () => {
  assert.equal(pkgName("0.4.6", "arm64"), "stabledge-tui-0.4.6-macos-arm64.pkg");
  assert.equal(pkgName("0.4.6", "x86_64"), "stabledge-tui-0.4.6-macos-x64.pkg");
});

test("入口是 exec 包装脚本，不是软链", () => {
  assert.equal(wrapperScript(), `#!/bin/sh\nexec "${INSTALL_DIR}/stabledge-tui" "$@"\n`);
});

test("随包 sh 脚本语法正确", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tui-pkg-test-"));
  try {
    for (const [name, text] of [
      ["wrapper", wrapperScript()],
      ["preinstall", preinstallScript()],
      ["uninstall", uninstallScript()],
    ]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, text);
      const r = spawnSync("/bin/sh", ["-n", file], { encoding: "utf-8" });
      assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("preinstall 以宿主所属用户停宿主后清旧目录，失败不阻断", () => {
  const text = preinstallScript();
  assert.match(text, /sudo -u "#\$uid" -H ".*stabledge-tui" --stop-host/);
  assert.match(text, /rm -rf "\$DIR"/);
  assert.match(text, /exit 0\n$/);
});

test("卸载只删程序、入口与安装记录，不碰用户数据", () => {
  const text = uninstallScript();
  assert.match(text, /--stop-host/);
  assert.ok(text.includes(`rm -f "${BIN_DIR}/stabledge-tui" "${BIN_DIR}/${UNINSTALL_NAME}"`));
  assert.ok(text.includes(`pkgutil --forget ${PKG_IDENTIFIER}`));
  assert.ok(!/Library|Application Support|\.stabledge/.test(text), "不删用户数据");
});

test("说明不出现 Windows 专属内容与「随行」", () => {
  const text = readmeText("0.4.6");
  assert.ok(text.includes(UNINSTALL_NAME));
  assert.ok(!/任务管理器|注册表|Windows Terminal|随行/.test(text));
});

test("签名参数：宿主、sidecar、python 解释器带 entitlements，其余只开 runtime", () => {
  assert.deepEqual(codesignArgs("stabledge-host", "/e.plist").slice(-2), [
    "--entitlements",
    "/e.plist",
  ]);
  assert.deepEqual(codesignArgs("python/bin/python3.12", "/e.plist").slice(-2), [
    "--entitlements",
    "/e.plist",
  ]);
  assert.deepEqual(codesignArgs("stabledge-tui", "/e.plist"), [
    "--force",
    "--options",
    "runtime",
    "--timestamp",
  ]);
  assert.deepEqual(codesignArgs("ripgrep/rg", "/e.plist"), [
    "--force",
    "--options",
    "runtime",
    "--timestamp",
  ]);
});

test("已有签名保留条件：Developer ID + runtime", () => {
  const ok =
    "Authority=Developer ID Application: Node.js Foundation (HX7739G8FX)\nCodeDirectory v=20500 flags=0x10000(runtime)";
  assert.ok(keepsExistingSignature(ok));
  assert.ok(!keepsExistingSignature("Signature=adhoc\nflags=0x20002(adhoc,linker-signed)"));
  assert.ok(
    !keepsExistingSignature(
      "Authority=Apple Code Signing Certification Authority\nflags=0x0(none)",
    ),
  );
});

test("签名顺序：库先、带 entitlements 的可执行最后，深的先签", () => {
  const order = signingOrder([
    "python/bin/python3.12",
    "stabledge-host",
    "python/lib/libpython3.12.dylib",
    "python/lib/python3.12/lib-dynload/_ssl.so",
    "stabledge-tui",
  ]);
  assert.deepEqual(order.slice(-2).sort(), ["python/bin/python3.12", "stabledge-host"].sort());
  assert.ok(
    order.indexOf("python/lib/python3.12/lib-dynload/_ssl.so") <
      order.indexOf("python/lib/libpython3.12.dylib"),
  );
});
