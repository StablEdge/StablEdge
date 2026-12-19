import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PC_CONTROL_MACOS_VARIANTS,
  checkPcHostBinary,
  parseLinkedLibraries,
  parseMinos,
  pcHostRel,
  sameVersion,
} from "./pc-control-macos-variants.mjs";

const [V14, V12] = PC_CONTROL_MACOS_VARIANTS;

const loadCommands = (minos) => `pc-host:
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos ${minos}
      sdk 27.0
   ntools 1
`;

const linked = (...libs) =>
  [
    "pc-host:",
    ...libs.map((l) => `\t${l} (compatibility version 1.0.0, current version 1.0.0)`),
  ].join("\n");

const SCK = "/System/Library/Frameworks/ScreenCaptureKit.framework/Versions/A/ScreenCaptureKit";
const APPKIT = "/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit";

function fakeSpawn({ minos, libs, fail = false }) {
  return (cmd, args) => {
    assert.equal(cmd, "otool");
    if (fail) return { status: 1, stdout: "", stderr: "boom" };
    if (args[0] === "-l") return { status: 0, stdout: loadCommands(minos) };
    if (args[0] === "-L") return { status: 0, stdout: linked(...libs) };
    throw new Error(`unexpected ${args}`);
  };
}

test("两个变体：14 版沿用原目录与 14.0，12 版独立目录、12.0、-D PC_HOST_MACOS12", () => {
  assert.equal(V14.id, "macos14");
  assert.equal(V14.minMacos, "14.0");
  assert.deepEqual([...V14.defines], []);
  assert.equal(pcHostRel(V14), "plugin/com.stabledge.pc-control.macos/payload/worker/pc-host");
  assert.equal(V14.bundleDir, "com.stabledge.pc-control");
  assert.equal(V12.id, "macos12");
  assert.equal(V12.minMacos, "12.0");
  assert.deepEqual([...V12.defines], ["PC_HOST_MACOS12"]);
  assert.equal(pcHostRel(V12), "plugin/com.stabledge.pc-control.macos12/payload/worker/pc-host");
  assert.equal(V12.bundleDir, "com.stabledge.pc-control.macos12");
  assert.deepEqual([...V12.forbiddenFrameworks], ["ScreenCaptureKit"]);
});

test("parseMinos 读 LC_BUILD_VERSION，兼容 LC_VERSION_MIN_MACOSX", () => {
  assert.equal(parseMinos(loadCommands("12.0")), "12.0");
  assert.equal(
    parseMinos(
      "Load command 8\n      cmd LC_VERSION_MIN_MACOSX\n  cmdsize 16\n  version 10.13\n      sdk 14.0\n",
    ),
    "10.13",
  );
  assert.equal(parseMinos("nothing"), null);
});

test("parseLinkedLibraries 去掉版本括注与首行文件名", () => {
  assert.deepEqual(parseLinkedLibraries(linked(APPKIT, SCK)), [APPKIT, SCK]);
});

test("sameVersion 忽略末尾 .0", () => {
  assert.ok(sameVersion("12", "12.0"));
  assert.ok(sameVersion("14.0", "14.0.0"));
  assert.ok(!sameVersion("12.0", "14.0"));
});

test("checkPcHostBinary：部署目标与禁止框架", () => {
  assert.deepEqual(
    checkPcHostBinary("x", V14, fakeSpawn({ minos: "14.0", libs: [APPKIT, SCK] })),
    [],
  );
  assert.deepEqual(checkPcHostBinary("x", V12, fakeSpawn({ minos: "12.0", libs: [APPKIT] })), []);
  const wrongTarget = checkPcHostBinary("x", V12, fakeSpawn({ minos: "14.0", libs: [APPKIT] }));
  assert.equal(wrongTarget.length, 1);
  assert.match(wrongTarget[0], /minos=14\.0/);
  const linksSck = checkPcHostBinary("x", V12, fakeSpawn({ minos: "12.0", libs: [APPKIT, SCK] }));
  assert.equal(linksSck.length, 1);
  assert.match(linksSck[0], /ScreenCaptureKit/);
  assert.match(checkPcHostBinary("x", V14, fakeSpawn({ fail: true }))[0], /otool -l 失败/);
});
