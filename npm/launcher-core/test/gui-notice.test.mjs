import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import {
  findGuiCommand,
  NOTICE_KEY,
  NOTICE_MARKER_FILE,
  noticeGuiCommandOnce,
  pathEntries,
} from "../lib/gui-notice.mjs";
import { createTranslator, LANG_EN, LANG_ZH } from "../lib/messages.mjs";

const ROOT = "C:\\Users\\u\\AppData\\Local\\StablEdge Me\\npm-runtime";
const GUI_BIN = "C:\\Users\\u\\AppData\\Local\\Programs\\StablEdge Me\\bin";
const NPM_BIN = "C:\\Users\\u\\AppData\\Roaming\\npm";
const GUI_EXE = path.win32.join(GUI_BIN, "seme.exe");
const ME = { command: "seme", guiSameCommand: true };

function run({ config = ME, platform = "win32", files = [GUI_EXE], pathValue } = {}) {
  const said = [];
  const written = [];
  const present = new Set(files);
  const shown = noticeGuiCommandOnce({
    config,
    platform,
    env: { Path: pathValue ?? `${NPM_BIN};"${GUI_BIN}";` },
    root: ROOT,
    say: (key, params) => said.push([key, params]),
    exists: (file) => present.has(file),
    writeMarker: (file) => written.push(file),
  });
  return { shown, said, written };
}

test("PATH is read case-insensitively, quotes stripped, empty entries dropped", () => {
  assert.deepEqual(pathEntries({ Path: ` a ;"b c";;` }), ["a", "b c"]);
  assert.deepEqual(pathEntries({ PATH: "x" }), ["x"]);
  assert.deepEqual(pathEntries({}), []);
});

test("only an .exe of the same name counts (npm shims are .cmd / .ps1 / extensionless)", () => {
  const env = { Path: `${NPM_BIN};${GUI_BIN}` };
  const npmShims = ["seme", "seme.cmd", "seme.ps1"].map((name) => path.win32.join(NPM_BIN, name));
  const only = (files) => (file) => files.includes(file);
  assert.equal(findGuiCommand({ env, command: "seme", exists: only(npmShims) }), null);
  const found = findGuiCommand({ env, command: "seme", exists: only([...npmShims, GUI_EXE]) });
  assert.equal(found, GUI_EXE);
});

test("the desktop command on PATH is announced once and the marker goes in the cache root", () => {
  const { shown, said, written } = run();
  assert.equal(shown, GUI_EXE);
  assert.deepEqual(said, [[NOTICE_KEY, { path: GUI_EXE }]]);
  assert.deepEqual(written, [path.win32.join(ROOT, NOTICE_MARKER_FILE)]);
  const again = run({ files: [GUI_EXE, path.win32.join(ROOT, NOTICE_MARKER_FILE)] });
  assert.equal(again.shown, null);
  assert.deepEqual(again.said, []);
});

test("nothing is said or recorded without the desktop command, opt-in or Windows", () => {
  for (const input of [
    { files: [] },
    { config: { command: "stabledge", guiSameCommand: false } },
    { platform: "linux" },
  ]) {
    const { shown, said, written } = run(input);
    assert.equal(shown, null);
    assert.deepEqual(said, []);
    assert.deepEqual(written, [], "no marker: the notice can still show once it is installed");
  }
});

test("the notice names the product, the command and where the other one is", () => {
  for (const language of [LANG_ZH, LANG_EN]) {
    const t = createTranslator(language, {
      brand: { command: "seme", package: "stabledge-me", product: "StablEdge Me" },
    });
    const text = t(NOTICE_KEY, { path: GUI_EXE });
    for (const part of ["StablEdge Me", "seme --version", GUI_EXE]) {
      assert.ok(text.includes(part), `${language}: ${part}`);
    }
  }
});
