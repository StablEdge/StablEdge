import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import {
  createTranslator,
  format,
  LANG_EN,
  LANG_ZH,
  MESSAGES,
  pickLanguage,
} from "../lib/messages.mjs";
import { MESSAGES as GITHUB_MESSAGES } from "../lib/sources/github/messages.mjs";

const HAN = /[\u4e00-\u9fff]/;
const PLACEHOLDER = /\{(\w+)\}/g;
const LIB_DIR = new URL("../lib/", import.meta.url);
const BIN_FILE = new URL("../bin/launcher.js", import.meta.url);
const MESSAGES_FILE = "messages.mjs";
const SOURCES_DIR = new URL("../lib/sources/", import.meta.url);
/**
 * Every download source's table, found on disk: the open-source export strips the team-only
 * sources (their own assertions live next to their tests), so nothing here names them.
 */
const SOURCE_TABLES = Object.freeze(
  Object.fromEntries(
    await Promise.all(
      fs
        .readdirSync(SOURCES_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(async ({ name }) => {
          const loaded = await import(new URL(`${name}/${MESSAGES_FILE}`, SOURCES_DIR).href);
          return [name, loaded.MESSAGES];
        }),
    ),
  ),
);
/** The runtime executable keeps its name in every product (tui-dist D5); nothing else may. */
const RUNTIME_EXE_NAME = /stabledge-tui/g;
const PRODUCT_LITERAL = /stabledge/i;

const placeholders = (text) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();

test("language comes from LC_ALL, then LANG, then the Windows locale", () => {
  assert.equal(pickLanguage({ env: { LANG: "zh_CN.UTF-8" }, platform: "linux" }), LANG_ZH);
  assert.equal(
    pickLanguage({ env: { LC_ALL: "en_US.UTF-8", LANG: "zh_CN" }, platform: "linux" }),
    LANG_EN,
  );
  assert.equal(pickLanguage({ env: {}, platform: "win32", intlLocale: "zh-CN" }), LANG_ZH);
  assert.equal(pickLanguage({ env: {}, platform: "win32", intlLocale: "en-US" }), LANG_EN);
  assert.equal(pickLanguage({ env: {}, platform: "linux", intlLocale: "zh-CN" }), LANG_EN);
  assert.equal(
    pickLanguage({ env: { LANG: "C" }, platform: "win32", intlLocale: "zh-CN" }),
    LANG_EN,
  );
  assert.equal(
    pickLanguage({ env: { LANG: " " }, platform: "win32", intlLocale: "ZH-tw" }),
    LANG_ZH,
  );
});

test("both languages have the same keys and placeholders", () => {
  const zh = MESSAGES[LANG_ZH];
  const en = MESSAGES[LANG_EN];
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of Object.keys(zh)) {
    assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), key);
    assert.equal(HAN.test(en[key]), false, key);
  }
});

test("source tables match across languages and never redefine a core key", () => {
  assert.equal(SOURCE_TABLES.github, GITHUB_MESSAGES);
  for (const [kind, table] of Object.entries(SOURCE_TABLES)) {
    const zh = table[LANG_ZH];
    const en = table[LANG_EN];
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), kind);
    for (const key of Object.keys(zh)) {
      assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), `${kind}.${key}`);
      assert.equal(HAN.test(en[key]), false, `${kind}.${key}`);
      assert.equal(MESSAGES[LANG_EN][key], undefined, `${kind}.${key} shadows a core key`);
    }
  }
});

test("core and GitHub sentences name no product: command, package and product are filled in", () => {
  const tables = [MESSAGES, GITHUB_MESSAGES];
  for (const table of tables) {
    for (const language of [LANG_ZH, LANG_EN]) {
      for (const [key, text] of Object.entries(table[language])) {
        assert.equal(PRODUCT_LITERAL.test(text.replace(RUNTIME_EXE_NAME, "")), false, key);
      }
    }
  }
});

test("errors tell the user what to do next", () => {
  const repairHint = [
    "sizeMismatch",
    "hashMismatch",
    "signatureInvalid",
    "signerMismatch",
    "payloadMissing",
  ];
  for (const key of repairHint) {
    assert.match(MESSAGES[LANG_ZH][key], /\{command\} --npm-repair/, key);
    assert.match(MESSAGES[LANG_EN][key], /\{command\} --npm-repair/, key);
  }
  for (const language of [LANG_ZH, LANG_EN]) {
    assert.match(GITHUB_MESSAGES[language].releaseUnreachable, /HTTPS_PROXY/);
  }
});

test("brand placeholders are filled per package; call params and source tables merge in", () => {
  const brand = { command: "seme", package: "stabledge-me", product: "StablEdge Me" };
  const t = createTranslator(LANG_EN, { brand, extra: GITHUB_MESSAGES });
  assert.match(t("hashMismatch"), /run seme --npm-repair/);
  assert.match(t("placeholderVersion", { version: "0.0.0" }), /npm i -g stabledge-me$/);
  assert.match(t("releaseMissing", { version: "0.4.7", file: "SHA256SUMS.txt" }), /StablEdge Me/);
  const zh = createTranslator(LANG_ZH, { brand, extra: GITHUB_MESSAGES });
  assert.match(zh("releaseMissing", { version: "0.4.7", file: "x" }), /StablEdge Me 的 GitHub/);
  assert.match(zh("downloading", { version: "0.4.7", size: "9 MB" }), /StablEdge Me 终端版/);
  assert.equal(
    createTranslator("fr", { extra: GITHUB_MESSAGES })("releaseHttp", {
      file: "f",
      status: 500,
    }).includes("HTTP 500"),
    true,
  );
});

test("format fills placeholders and keeps unknown ones", () => {
  assert.equal(format("a {x} b {y}", { x: 1 }), "a 1 b {y}");
  const t = createTranslator("fr");
  assert.equal(t("installed", { dir: "D" }), "Installed to D");
  assert.equal(t("no-such-key"), "no-such-key");
});

test("no Chinese text outside the messages.mjs files", () => {
  const files = fs
    .readdirSync(LIB_DIR, { recursive: true })
    .map((name) => String(name).split("\\").join("/"))
    .filter((name) => name.endsWith(".mjs") && name.split("/").pop() !== MESSAGES_FILE);
  assert.ok(files.includes("sources/github/index.mjs"));
  for (const name of files) {
    assert.equal(HAN.test(fs.readFileSync(new URL(name, LIB_DIR), "utf8")), false, name);
  }
  assert.equal(HAN.test(fs.readFileSync(BIN_FILE, "utf8")), false);
});
