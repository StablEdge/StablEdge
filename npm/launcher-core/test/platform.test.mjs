import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ARCHIVE_ROOT_TEMPLATE,
  archiveRootName,
  REASON_PENDING,
  REASON_UNSUPPORTED,
  resolveTarget,
  WINDOWS_10,
  WINDOWS_11,
  WINDOWS_11_MIN_BUILD,
  windowsBuild,
  windowsMajor,
} from "../lib/platform.mjs";

test("win32 x64 is supported and runs stabledge-tui.exe", () => {
  const resolved = resolveTarget("win32", "x64");
  assert.equal(resolved.supported, true);
  assert.equal(resolved.target.exeName, "stabledge-tui.exe");
  assert.equal(resolved.target.verifiesSignatures, true);
});

test("win32 arm64 and macOS are not supported", () => {
  for (const [platform, arch] of [
    ["win32", "arm64"],
    ["darwin", "x64"],
    ["darwin", "arm64"],
    ["linux", "arm64"],
  ]) {
    assert.deepEqual(resolveTarget(platform, arch), {
      supported: false,
      reasonKey: REASON_UNSUPPORTED,
    });
  }
});

test("linux x64 is reported as not supported yet", () => {
  assert.deepEqual(resolveTarget("linux", "x64"), { supported: false, reasonKey: REASON_PENDING });
});

test("archive root follows the tui-dist naming", () => {
  const { target } = resolveTarget("win32", "x64");
  assert.equal(ARCHIVE_ROOT_TEMPLATE, "{stem}-{version}-{os}-{arch}");
  assert.equal(
    archiveRootName(target, "0.4.6", "stabledge-tui"),
    "stabledge-tui-0.4.6-windows-x64",
  );
  assert.equal(
    archiveRootName(target, "0.4.7", "stabledge-me-tui"),
    "stabledge-me-tui-0.4.7-windows-x64",
  );
  assert.equal(target.archiveExtension, ".zip");
});

test("Windows 11 starts at build 22000 (same as update_policy.rs)", () => {
  assert.equal(WINDOWS_11_MIN_BUILD, 22000);
  assert.equal(windowsMajor("10.0.22000"), WINDOWS_11);
  assert.equal(windowsMajor("10.0.21999"), WINDOWS_10);
  assert.equal(windowsMajor("10.0.19045"), WINDOWS_10);
  assert.equal(windowsMajor("10.0.22631"), WINDOWS_11);
});

test("unreadable build numbers count as Windows 11", () => {
  assert.equal(windowsBuild("garbage"), null);
  assert.equal(windowsBuild("10.0"), null);
  assert.equal(windowsBuild(""), null);
  assert.equal(windowsMajor("garbage"), WINDOWS_11);
  assert.equal(windowsBuild(" 10.0.19045 "), 19045);
});
