#!/usr/bin/env node
// 宿主只嵌入它自己用到的终端版语言键（G4，用户 12-01 定）：生成 tui/host-i18n-keys.json。
//
// 宿主 crate（src-tauri）依赖终端客户端库时打开 `host-i18n` feature，tui/build.rs 按这份清单把
// 每个「语种 × 命名空间」的语言包过滤后再嵌入；纯终端客户端（tui/Cargo.toml 单独编）不开这个
// feature，照旧嵌全量，一个键都不少。
//
// 清单怎么来（配置在 scripts/tui-host-i18n-keys.config.json，说明见 docs/tui/终端版多语言约定.md §8）：
//   - namespaced：目录下所有 .rs（含测试）里形如 `<命名空间>:<键>` 的字符串字面量，键在 zh-CN 里
//     存在（复数键认 `_one` / `_other` 等后缀）才收；
//   - bare：宿主自己补前缀的地方（手机视图补 `chat:`、任务引擎补 `tasks:`），目录下不带前缀、在该
//     命名空间 zh-CN 里存在的点分字面量；
//   - dataSources：非 Rust 文件里的键：单个文件（任务节点 schema 的 labelKey），或整个目录（sidecar
//     以 `@i18n:` 引用下发、宿主翻给手机的状态键），目录源可以登记 dynamicPattern，命中它
//     （键是变量拼的）的文件必须列进 dynamicSites 并说明键从哪条 pattern 收；
//   - dynamicPrefixes：运行时拼出来的键，整组按前缀登记，写明在哪拼的。
//
// 兜底（`--check`，接在 npm run check:tui-i18n 里，进 check:all）：
//   1. 重新扫一遍和提交的清单逐字比对，新用了键没重新生成就报错；
//   2. 新的动态拼键：带命名空间、以点结尾的前缀字面量，bare 目录里以点结尾的前缀字面量或
//      `format!("a.b.{x}")` 模板，没登记进 dynamicPrefixes 的报错；只有命名空间的字面量
//      （`"chat:"`）出现在 namespacePrefixSites 以外的文件也报错；
//   3. 登记的前缀、数据源里的键在 zh-CN 里一个都对不上的报错（过期登记）；
//   4. 目录数据源里新的变量拼键（命中 dynamicPattern、不在 dynamicSites）报错。
//
// 用法：node scripts/gen-tui-host-i18n-keys.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { tokenize } from "./tui-i18n-scan.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CONFIG_FILE = "scripts/tui-host-i18n-keys.config.json";
export const OUTPUT_FILE = "tui/host-i18n-keys.json";
const LOCALES_DIR = "src/i18n/locales";
const BASE_LOCALE = "zh-CN";
const BUILD_RS = "tui/build.rs";
const NAMESPACES_DECL = /const NAMESPACES:[^=]*=\s*\[([^\]]*)\]/;
/** 点分键（可以以点结尾，表示前缀）。 */
const KEY_BODY = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.?$/;
/** bare 目录里只认带点的：单个词（`"status"`）多半不是键。 */
const BARE_KEY = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+\.?$/;
/** `format!("worker.bg.{group}…")`：点分前缀后面直接跟插值。 */
const FORMAT_KEY_TEMPLATE = /^([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.)\{/;
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const PREFIX_END = ".";
const NOTE_FIELD = "//";
const GENERATED_NOTE =
  "生成文件，勿手改：node scripts/gen-tui-host-i18n-keys.mjs（配置 scripts/tui-host-i18n-keys.config.json）。" +
  "宿主打开 host-i18n 时 tui/build.rs 只嵌入这里列的键；以点结尾的是前缀。";
const SOURCE_EXTENSION = ".rs";

const posix = (p) => p.split(path.sep).join("/");

/** tui/build.rs 的 `NAMESPACES`（客户端嵌入的命名空间，宿主只会从这几个里取）。 */
export function readNamespaces(root) {
  const decl = NAMESPACES_DECL.exec(fs.readFileSync(path.join(root, BUILD_RS), "utf8"));
  if (!decl) throw new Error(`${BUILD_RS}: 找不到 NAMESPACES`);
  return [...decl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** zh-CN 各命名空间的键表：`{ [ns]: { keys: Set, bases: Set, sorted: string[] } }`。 */
export function loadBase(root, namespaces) {
  const out = {};
  for (const ns of namespaces) {
    const file = path.join(root, LOCALES_DIR, BASE_LOCALE, `${ns}.json`);
    const table = JSON.parse(fs.readFileSync(file, "utf8"));
    const keys = Object.keys(table).filter((k) => typeof table[k] === "string");
    out[ns] = indexKeys(keys);
  }
  return out;
}

export function indexKeys(keys) {
  return {
    keys: new Set(keys),
    bases: new Set(keys.map((k) => k.replace(PLURAL_SUFFIX, ""))),
    sorted: [...keys].sort(),
  };
}

/** `body` 在键表里是什么：`"key"`（含复数基键）、`"prefix"`（以点结尾且有键以它开头）或 `null`。 */
export function resolve(index, body) {
  if (!index) return null;
  if (body.endsWith(PREFIX_END)) {
    return index.sorted.some((k) => k.startsWith(body)) ? "prefix" : null;
  }
  return index.keys.has(body) || index.bases.has(body) ? "key" : null;
}

/** 一个键是否被清单条目覆盖（与 tui/build.rs 的 `keeps` 同一口径）。 */
export function covers(entries, key) {
  const base = key.replace(PLURAL_SUFFIX, "");
  return entries.some((e) =>
    e.endsWith(PREFIX_END) ? key.startsWith(e) : e === key || e === base,
  );
}

function walk(dir, extension = SOURCE_EXTENSION, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, extension, out);
    else if (entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

/** 一个文件的字符串字面量 `{ value, line, format }`；`format` 表示它是 `format!(` 的第一个参数。 */
export function literals(source) {
  const tokens = tokenize(source);
  const out = [];
  tokens.forEach((tok, i) => {
    if (tok.type !== "str") return;
    const format =
      tokens[i - 1]?.value === "(" &&
      tokens[i - 2]?.value === "!" &&
      tokens[i - 3]?.value === "format";
    out.push({ value: tok.value, line: tok.line, format });
  });
  return out;
}

/**
 * 扫源码与数据源，返回 `{ entries: { [ns]: Set }, problems: string[] }`。
 * `files` 可注入（单测用）：`{ [相对路径]: 源码 }`；不传时读 `root` 下的真实文件。
 */
export function collect(root, config, base, files = null) {
  const namespaces = Object.keys(base);
  const entries = Object.fromEntries(namespaces.map((ns) => [ns, new Set()]));
  const problems = [];
  const declared = (config.dynamicPrefixes ?? []).map((d) => d.key);
  const prefixSites = new Set((config.namespacePrefixSites ?? []).map((s) => s.file));
  const isDeclared = (full) => declared.some((d) => full.startsWith(d));
  const sourcesUnder = (dir, extension = SOURCE_EXTENSION) =>
    files
      ? Object.entries(files).filter(
          ([rel]) => rel.startsWith(`${dir}/`) && rel.endsWith(extension),
        )
      : walk(path.join(root, dir), extension).map((f) => [
          posix(path.relative(root, f)),
          fs.readFileSync(f, "utf8"),
        ]);

  for (const scan of config.scan ?? []) {
    for (const [rel, source] of sourcesUnder(scan.dir)) {
      for (const lit of literals(source)) {
        const where = `${rel}:${lit.line}`;
        if (scan.mode === "namespaced") {
          scanNamespaced(lit, where, rel, { base, entries, problems, isDeclared, prefixSites });
        } else if (scan.mode === "bare") {
          scanBare(lit, where, scan.namespace, { base, entries, problems, isDeclared });
        }
      }
    }
  }
  for (const source of config.dataSources ?? []) {
    collectDataSource(source, { root, files, base, entries, problems, sourcesUnder });
  }
  for (const { key, site } of config.dynamicPrefixes ?? []) {
    const [ns, body] = splitFull(key);
    if (!body?.endsWith(PREFIX_END) || resolve(base[ns], body) !== "prefix") {
      problems.push(`dynamicPrefixes「${key}」在 zh-CN 里没有以它开头的键（登记过期？）`);
      continue;
    }
    if (!files && !fs.existsSync(path.join(root, site)))
      problems.push(`dynamicPrefixes「${key}」的 site 不存在：${site}`);
    entries[ns].add(body);
  }
  return { entries, problems };
}

/** 一个数据源：单文件（`file`）或目录（`dir` + `extension`，`exclude` 去掉测试）。 */
function collectDataSource(source, ctx) {
  const { namespace, dir } = source;
  const where = source.file ?? dir;
  const exclude = source.exclude ? new RegExp(source.exclude) : null;
  const texts = source.file
    ? [
        [
          source.file,
          ctx.files?.[source.file] ?? fs.readFileSync(path.join(ctx.root, source.file), "utf8"),
        ],
      ]
    : ctx.sourcesUnder(dir, source.extension).filter(([rel]) => !exclude?.test(rel));
  const patterns = (source.patterns ?? [source.pattern]).map((p) => new RegExp(p, "g"));
  const dynamic = source.dynamicPattern ? new RegExp(source.dynamicPattern) : null;
  const dynamicSites = new Set((source.dynamicSites ?? []).map((s) => s.file));
  let hits = 0;
  for (const [rel, text] of texts) {
    if (dynamic?.test(text) && !dynamicSites.has(rel)) {
      ctx.problems.push(`${rel}: 变量拼的 ${namespace} 键，登记进 dynamicSites 并说明键从哪收`);
    }
    for (const m of patterns.flatMap((p) => [...text.matchAll(p)])) {
      if (resolve(ctx.base[namespace], m[1]) === "key") {
        ctx.entries[namespace].add(m[1]);
        hits += 1;
      } else {
        ctx.problems.push(`${rel}: 「${namespace}:${m[1]}」在 zh-CN 里不存在`);
      }
    }
  }
  for (const site of dynamicSites) {
    if (!texts.some(([rel, text]) => rel === site && dynamic?.test(text))) {
      ctx.problems.push(`${where}: dynamicSites 的 ${site} 已不再拼键（登记过期？）`);
    }
  }
  if (hits === 0) ctx.problems.push(`${where}: 按 pattern 一个键都没取到（数据源过期？）`);
}

function splitFull(full) {
  const at = full.indexOf(":");
  return at < 0 ? [null, null] : [full.slice(0, at), full.slice(at + 1)];
}

function scanNamespaced(lit, where, rel, ctx) {
  const [ns, body] = splitFull(lit.value);
  if (!ns || !(ns in ctx.base)) return;
  if (body === "") {
    if (!ctx.prefixSites.has(rel)) {
      ctx.problems.push(
        `${where}: 只有命名空间的「${lit.value}」多半在拼键，登记进 namespacePrefixSites 并说明键从哪收集`,
      );
    }
    return;
  }
  const template = FORMAT_KEY_TEMPLATE.exec(body);
  if (lit.format && template) {
    if (!ctx.isDeclared(`${ns}:${template[1]}`)) {
      ctx.problems.push(`${where}: 动态拼键「${lit.value}」没登记进 dynamicPrefixes`);
    }
    return;
  }
  if (!KEY_BODY.test(body)) return;
  const kind = resolve(ctx.base[ns], body);
  if (kind === "key") ctx.entries[ns].add(body);
  else if (kind === "prefix" && !ctx.isDeclared(lit.value)) {
    ctx.problems.push(`${where}: 前缀「${lit.value}」多半在拼键，登记进 dynamicPrefixes`);
  }
}

function scanBare(lit, where, ns, ctx) {
  const template = FORMAT_KEY_TEMPLATE.exec(lit.value);
  if (lit.format && template) {
    if (
      resolve(ctx.base[ns], template[1]) === "prefix" &&
      !ctx.isDeclared(`${ns}:${template[1]}`)
    ) {
      ctx.problems.push(`${where}: 动态拼键「${lit.value}」（${ns}）没登记进 dynamicPrefixes`);
    }
    return;
  }
  if (!BARE_KEY.test(lit.value)) return;
  const kind = resolve(ctx.base[ns], lit.value);
  if (kind === "key") ctx.entries[ns].add(lit.value);
  else if (kind === "prefix" && !ctx.isDeclared(`${ns}:${lit.value}`)) {
    ctx.problems.push(`${where}: 前缀「${lit.value}」（${ns}）多半在拼键，登记进 dynamicPrefixes`);
  }
}

/** 清单正文：每个命名空间排好序，已被前缀覆盖的单键去掉。 */
export function render(entries) {
  const out = { [NOTE_FIELD]: GENERATED_NOTE };
  for (const ns of Object.keys(entries)) {
    const all = [...entries[ns]].sort();
    const prefixes = all.filter((e) => e.endsWith(PREFIX_END));
    out[ns] = all.filter((e) => e.endsWith(PREFIX_END) || !prefixes.some((p) => e.startsWith(p)));
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** 15 种语言里，过滤前后要嵌入的 JSON 字节数（过滤后按紧凑 JSON 估，同 build.rs 的输出）。 */
export function measure(root, namespaces, listing) {
  let full = 0;
  let kept = 0;
  for (const locale of fs.readdirSync(path.join(root, LOCALES_DIR))) {
    for (const ns of namespaces) {
      const file = path.join(root, LOCALES_DIR, locale, `${ns}.json`);
      if (!fs.existsSync(file)) continue;
      full += fs.statSync(file).size;
      const table = JSON.parse(fs.readFileSync(file, "utf8"));
      const keep = Object.fromEntries(
        Object.entries(table).filter(
          ([k, v]) => typeof v === "string" && covers(listing[ns] ?? [], k),
        ),
      );
      if (Object.keys(keep).length > 0) kept += Buffer.byteLength(JSON.stringify(keep));
    }
  }
  return { full, kept };
}

function main(argv) {
  const check = argv.includes("--check");
  const config = JSON.parse(fs.readFileSync(path.join(repo, CONFIG_FILE), "utf8"));
  const namespaces = readNamespaces(repo);
  const base = loadBase(repo, namespaces);
  const { entries, problems } = collect(repo, config, base);
  if (problems.length > 0) {
    console.error(
      `宿主语言键清单：${problems.length} 处问题\n${problems.map((p) => `  ${p}`).join("\n")}`,
    );
    return 1;
  }
  const text = render(entries);
  const target = path.join(repo, OUTPUT_FILE);
  if (check) {
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
    if (current !== text) {
      console.error(
        `${OUTPUT_FILE} 过期（宿主代码新用了键或删了键）：跑 node scripts/gen-tui-host-i18n-keys.mjs 重新生成后提交`,
      );
      return 1;
    }
    console.log(`${OUTPUT_FILE} 与代码一致`);
    return 0;
  }
  fs.writeFileSync(target, text);
  const listing = JSON.parse(text);
  const { full, kept } = measure(repo, namespaces, listing);
  const count = namespaces.reduce((n, ns) => n + listing[ns].length, 0);
  console.log(
    `写入 ${OUTPUT_FILE}：${count} 条；宿主嵌入语言包 ${full} → ${kept} 字节（省 ${full - kept}）`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
