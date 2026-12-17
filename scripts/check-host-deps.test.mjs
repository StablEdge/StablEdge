import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  cargoTreeArgs,
  crateNames,
  FORBIDDEN_CRATES,
  forbiddenHits,
  HOST_PACKAGE,
  invertCommand,
  isForbidden,
} from "./check-host-deps.mjs";

const CARGO_TOML = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src-tauri",
  "Cargo.toml",
);

const CLEAN_TREE = [
  "agent-desktop v0.4.6 (D:\\repo\\src-tauri)",
  "anyhow v1.0.98",
  "tokio v1.45.0",
  "tokio-macros v2.5.0 (proc-macro)",
  "tokio v1.45.0 (*)",
  "tauri-winres v0.3.1",
  "",
].join("\n");

test("cargo tree runs on the host package without default features, normal edges, all targets", () => {
  const args = cargoTreeArgs();
  assert.equal(args[0], "tree");
  assert.equal(args[args.indexOf("-p") + 1], HOST_PACKAGE);
  assert.equal(HOST_PACKAGE, "agent-desktop");
  assert.ok(args.includes("--no-default-features"));
  assert.equal(args[args.indexOf("-e") + 1], "normal");
  assert.equal(args[args.indexOf("--target") + 1], "all");
  assert.equal(args[args.indexOf("--prefix") + 1], "none");
});

test("the forbidden list covers tauri, the webviews, gtk, cpal and the toast library", () => {
  for (const name of [
    "tauri",
    "tauri-runtime",
    "tauri-runtime-wry",
    "tao",
    "muda",
    "wry",
    "webview2-com",
    "gtk",
    "webkit2gtk",
    "cpal",
    "tauri-plugin-shell",
    "tauri-plugin-updater",
    "tauri-winrt-notification",
  ]) {
    assert.ok(isForbidden(name), name);
  }
  assert.equal(FORBIDDEN_CRATES.length, 11);
});

test("look-alike names are not forbidden", () => {
  for (const name of [
    "tauri-winres",
    "tauri-utils-x",
    "gtk-sys-free",
    "taol",
    "cpal-free",
    "wry2",
    "tauri-winrt-notification-x",
  ]) {
    assert.equal(isForbidden(name), false, name);
  }
});

test("crate names are parsed once each, skipping blanks and dedupe markers", () => {
  assert.deepEqual(crateNames(CLEAN_TREE), [
    "agent-desktop",
    "anyhow",
    "tokio",
    "tokio-macros",
    "tauri-winres",
  ]);
  assert.deepEqual(forbiddenHits(CLEAN_TREE), []);
});

test("forbidden crates in the tree are reported in order of first appearance", () => {
  const tree = `${CLEAN_TREE}wry v0.53.0\ntauri v2.5.0\ncpal v0.16.0\nwry v0.53.0 (*)\r\ntauri-plugin-dialog v2.3.0\n`;
  assert.deepEqual(forbiddenHits(tree), ["wry", "tauri", "cpal", "tauri-plugin-dialog"]);
});

test("the invert hint names the crate and keeps the host flags", () => {
  const command = invertCommand("wry");
  assert.match(command, /-i wry$/);
  assert.match(command, /--no-default-features/);
  assert.match(command, /--target all/);
});

/** Cargo.toml 里某个依赖的那一行（`name = …`），只看依赖表。 */
function dependencyLines(text, name) {
  const lines = [];
  let inDeps = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]/.exec(line.trim());
    if (header) {
      inDeps =
        /(^|\.)dependencies$/.test(header[1].replace(/"/g, "")) && !header[1].includes("dev-");
      continue;
    }
    if (inDeps && new RegExp(`^${name}\\s*=`).test(line.trim())) lines.push(line.trim());
  }
  return lines;
}

test("every forbidden direct dependency in Cargo.toml is optional (pulled in only by features)", () => {
  const text = fs.readFileSync(CARGO_TOML, "utf8");
  const direct = [
    "tauri",
    "tauri-plugin-shell",
    "tauri-plugin-dialog",
    "tauri-plugin-http",
    "tauri-plugin-single-instance",
    "tauri-plugin-deep-link",
    "tauri-plugin-window-state",
    "tauri-plugin-notification",
    "tauri-plugin-updater",
    "webview2-com",
    "cpal",
    "tauri-winrt-notification",
  ];
  for (const name of direct) {
    const lines = dependencyLines(text, name);
    assert.ok(lines.length > 0, `${name} 不在 Cargo.toml 的依赖表里`);
    for (const line of lines) {
      assert.match(line, /optional\s*=\s*true/, `${name} 不是 optional：${line}`);
    }
  }
});

test("gui turns on dictation and focus-screen; the default is gui", () => {
  const text = fs.readFileSync(CARGO_TOML, "utf8");
  const features = text.slice(text.indexOf("[features]"));
  assert.match(features, /^default = \["gui"\]/m);
  const gui = /^gui = \[([\s\S]*?)\]/m.exec(features)?.[1] ?? "";
  assert.match(gui, /"dictation"/);
  assert.match(gui, /"focus-screen"/);
  assert.match(gui, /"dep:tauri"/);
  assert.match(features, /^dictation = \["dep:cpal"\]/m);
});

test("the toast library is a gui-only optional dependency and is reported when it leaks in", () => {
  const text = fs.readFileSync(CARGO_TOML, "utf8");
  const features = text.slice(text.indexOf("[features]"));
  const gui = /^gui = \[([\s\S]*?)\]/m.exec(features)?.[1] ?? "";
  assert.match(gui, /"dep:tauri-winrt-notification"/);
  const tree = `${CLEAN_TREE}tauri-winrt-notification v0.7.2\n`;
  assert.deepEqual(forbiddenHits(tree), ["tauri-winrt-notification"]);
});
