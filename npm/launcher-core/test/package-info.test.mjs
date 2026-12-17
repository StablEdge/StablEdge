import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import {
  brandParams,
  LAUNCHER_FIELD,
  loadSource,
  parseLauncherConfig,
  parsePackageConfig,
} from "../lib/package-info.mjs";
import { FLAVORS, ME } from "../../../scripts/tui-dist-flavor.mjs";

const ME_MANIFEST = JSON.parse(
  fs.readFileSync(new URL("../../stabledge-me/package.json", import.meta.url), "utf8"),
);

const valid = () => ({
  name: "pkg",
  version: "0.4.7",
  [LAUNCHER_FIELD]: {
    command: "cmd",
    product: "Product",
    archiveStem: "pkg-tui",
    cacheDir: { win32: "Product", linux: "product" },
    source: { kind: "github", repository: "o/r" },
  },
});

test("the Me package: command seme, its own cache, GitHub source, Me archive name", () => {
  const config = parseLauncherConfig(ME_MANIFEST);
  assert.equal(config.packageName, "stabledge-me");
  assert.equal(config.command, "seme");
  assert.equal(config.product, "StablEdge Me");
  assert.deepEqual(config.cacheDir, { win32: "StablEdge Me", linux: "stabledge-me" });
  assert.equal(config.source.kind, "github");
  assert.equal(config.source.repository, "stabledge/stabledge");
  // The Me desktop app puts bin\seme.exe on PATH: tell npm users once (gui-notice.mjs).
  assert.equal(config.guiSameCommand, true);
  // Same names as the Me terminal zip and data directory (scripts/tui-dist-flavor.mjs).
  assert.equal(config.archiveStem, FLAVORS[ME].zipStem);
  assert.equal(config.cacheDir.win32, FLAVORS[ME].dataDir);
  assert.deepEqual(ME_MANIFEST.bin, { seme: "bin/launcher.js" });
  assert.deepEqual(ME_MANIFEST.os, ["win32"]);
  for (const file of ["bin/", "lib/", "README.md", "LICENSE", "NOTICE"]) {
    assert.ok(ME_MANIFEST.files.includes(file), file);
  }
  assert.equal(ME_MANIFEST.version, "0.0.0");
});

test("guiSameCommand is optional and off by default", () => {
  assert.equal(parseLauncherConfig(valid()).guiSameCommand, false);
  const on = valid();
  on[LAUNCHER_FIELD].guiSameCommand = true;
  assert.equal(parseLauncherConfig(on).guiSameCommand, true);
});

test("brand placeholders come from the config", () => {
  assert.deepEqual(brandParams(parseLauncherConfig(valid())), {
    command: "cmd",
    package: "pkg",
    product: "Product",
  });
});

test("a broken config is reported as an incomplete package, naming the field", () => {
  const cases = [
    [(m) => delete m.name, "name"],
    [(m) => delete m[LAUNCHER_FIELD], LAUNCHER_FIELD],
    [(m) => (m[LAUNCHER_FIELD].command = "Bad Name"), "command"],
    [(m) => (m[LAUNCHER_FIELD].product = " "), "product"],
    [(m) => (m[LAUNCHER_FIELD].archiveStem = "a/b"), "archiveStem"],
    [(m) => delete m[LAUNCHER_FIELD].cacheDir.linux, "cacheDir.linux"],
    [(m) => (m[LAUNCHER_FIELD].cacheDir.win32 = "..\\x"), "cacheDir.win32"],
    [(m) => (m[LAUNCHER_FIELD].cacheDir.win32 = ".."), "cacheDir.win32"],
    [(m) => (m[LAUNCHER_FIELD].source = { kind: "../x" }), "source.kind"],
    [(m) => delete m[LAUNCHER_FIELD].source, "source.kind"],
    [(m) => (m[LAUNCHER_FIELD].guiSameCommand = "yes"), "guiSameCommand"],
  ];
  for (const [mutate, field] of cases) {
    const manifest = valid();
    mutate(manifest);
    assert.throws(
      () => parseLauncherConfig(manifest),
      (error) => error.key === "packageIncomplete" && error.params.file.endsWith(field),
      field,
    );
  }
});

test("sources load from lib/sources/<kind>/; a missing one means an incomplete package", async () => {
  const github = await loadSource(parseLauncherConfig(valid()));
  assert.equal(typeof github.obtainArchive, "function");
  assert.ok(github.MESSAGES.en.releaseMissing);
  const missing = { source: { kind: "nope" } };
  await assert.rejects(
    loadSource(missing),
    (error) =>
      error.key === "packageIncomplete" && error.params.file === "lib/sources/nope/index.mjs",
  );
});

test("package.generated.json needs executables and a signer subject string", () => {
  assert.deepEqual(parsePackageConfig({ ownExecutables: ["a.exe"], signerSubject: "" }), {
    ownExecutables: ["a.exe"],
    signerSubject: "",
  });
  for (const data of [null, { ownExecutables: [], signerSubject: "" }, { ownExecutables: ["a"] }]) {
    assert.throws(
      () => parsePackageConfig(data),
      (error) => error.key === "packageIncomplete",
    );
  }
});
