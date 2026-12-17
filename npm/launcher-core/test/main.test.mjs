import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { EXIT_FAILURE, EXIT_INSTALL, EXIT_OK, EXIT_UNSUPPORTED_PLATFORM } from "../lib/errors.mjs";
import { main } from "../lib/main.mjs";

const ME_MANIFEST = JSON.parse(
  fs.readFileSync(new URL("../../stabledge-me/package.json", import.meta.url), "utf8"),
);
const ENV = { LANG: "en_US.UTF-8", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };

function sink() {
  return {
    text: "",
    isTTY: false,
    write(chunk) {
      this.text += chunk;
      return true;
    },
  };
}

async function run(argv, overrides = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main({
    argv,
    env: ENV,
    platform: "win32",
    arch: "x64",
    osRelease: "10.0.22631",
    homedir: "C:\\Users\\me",
    stdout,
    stderr,
    manifest: ME_MANIFEST,
    ...overrides,
  });
  return { code, out: stdout.text, err: stderr.text };
}

test("help uses the package's own command name", async () => {
  const { code, out } = await run(["--npm-help"]);
  assert.equal(code, EXIT_OK);
  assert.match(out, /seme --npm-repair/);
  assert.match(out, /seme --npm-where/);
  assert.equal(/stabledge/.test(out), false);
});

test("the Me cache directory is printed by --npm-where", async () => {
  const { code, out } = await run(["--npm-where"]);
  assert.equal(code, EXIT_OK);
  assert.equal(out.trim(), "C:\\Users\\me\\AppData\\Local\\StablEdge Me\\npm-runtime");
});

test("the unreleased 0.0.0 copy refuses to download and names the right package", async () => {
  const { code, err } = await run([]);
  assert.equal(code, EXIT_FAILURE);
  assert.match(err, /npm i -g stabledge-me/);
});

test("Linux is reported as not shipped yet, with the product name", async () => {
  const { code, err } = await run([], { platform: "linux", env: { LANG: "en_US.UTF-8" } });
  assert.equal(code, EXIT_UNSUPPORTED_PLATFORM);
  assert.match(err, /StablEdge Me download page/);
});

test("a package without its config or its source is reported as incomplete", async () => {
  const noConfig = { name: "stabledge-me", version: "0.4.7" };
  const first = await run(["--npm-help"], { manifest: noConfig });
  assert.equal(first.code, EXIT_INSTALL);
  assert.match(first.err, /package\.json#stabledgeLauncher/);
  const otherSource = structuredClone(ME_MANIFEST);
  otherSource.stabledgeLauncher.source = { kind: "missing" };
  const second = await run(["--npm-where"], { manifest: otherSource });
  assert.equal(second.code, EXIT_INSTALL);
  assert.match(second.err, /lib\/sources\/missing\/index\.mjs/);
  assert.match(second.err, /npm i -g stabledge-me/);
});
