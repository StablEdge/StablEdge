/**
 * 共用夹具对拍（fixtures.parity.test.ts）的辅助：夹具宏展开（与 src-tauri/tests/mobile_fixtures/expand.rs
 * 同一套规则）和读 Rust 常量表（宿主侧投影照抄的 TS 常量，两边逐项比对）。只给测试用。
 */
import { readFileSync } from "node:fs";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Loose = Record<string, any>;

const VIEW_DIR = new URL("../../../src-tauri/src/mobile/business/view/", import.meta.url);

// ── 夹具宏：`$def` / `$repeat` / `$concat` / `$merge` / `$range`（`{i}`、`{"$i": k}`）──

function substitute(value: Json, index: number): Json {
  if (typeof value === "string") return value.split("{i}").join(String(index));
  if (Array.isArray(value)) return value.map((item) => substitute(item, index));
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const shift = value.$i;
    if (keys.length === 1 && typeof shift === "number") return index + shift;
    return Object.fromEntries(keys.map((key) => [key, substitute(value[key], index)]));
  }
  return value;
}

function concat(items: Json[]): Json {
  if (items.every((item) => typeof item === "string")) return items.join("");
  return items.flatMap((item) => (Array.isArray(item) ? item : [item]));
}

function expandMacro(name: string, arg: any, defs: Loose): Json | undefined {
  const parts = () => ((arg ?? []) as Json[]).map((item) => expand(item, defs));
  switch (name) {
    case "$def":
      if (!(arg in defs)) throw new Error(`unknown def ${arg}`);
      return expand(defs[arg], defs);
    case "$repeat":
      return String(arg[0]).repeat(Number(arg[1]));
    case "$concat":
      return concat(parts());
    case "$merge":
      return Object.assign({}, ...parts());
    case "$range": {
      const start = Number(arg.start ?? 0);
      const count = Number(arg.count ?? 0);
      return Array.from({ length: count }, (_, k) => expand(substitute(arg.item, start + k), defs));
    }
    default:
      return undefined;
  }
}

/** 展开 `value` 里的全部宏。 */
export function expand(value: Json, defs: Loose): Json {
  if (Array.isArray(value)) return value.map((item) => expand(item, defs));
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const out = expandMacro(keys[0], value[keys[0]], defs);
      if (out !== undefined) return out;
    }
    return Object.fromEntries(keys.map((key) => [key, expand(value[key], defs)]));
  }
  return value;
}

// ── Rust 常量表 ──

/** `pub const <name>: &[...] = &[ ... ];` 的方括号内文。 */
function rustConstBody(file: string, name: string): string {
  const source = readFileSync(new URL(file, VIEW_DIR), "utf-8");
  const found = new RegExp(`pub const ${name}: &\\[[^\\]]*\\] = &\\[([\\s\\S]*?)\\];`).exec(source);
  if (!found) throw new Error(`${file}: const ${name} not found`);
  return found[1];
}

/** `&[&str]` 常量的各项。 */
export function rustStrings(file: string, name: string): string[] {
  return [...rustConstBody(file, name).matchAll(/"([^"]*)"/g)].map((match) => match[1]);
}

/** `&[(&str, &str)]` 常量的各项。 */
export function rustPairs(file: string, name: string): Array<[string, string]> {
  const pairs = rustConstBody(file, name).matchAll(/\(\s*"([^"]*)",\s*"([^"]*)"\s*,?\s*\)/g);
  return [...pairs].map((match) => [match[1], match[2]]);
}

/** `&[(u32, u32)]` 常量的各项（十六进制或十进制字面量）。 */
export function rustNumberPairs(file: string, name: string): Array<[number, number]> {
  const literal = "(0x[0-9a-fA-F_]+|[0-9_]+)";
  const pattern = new RegExp(`\\(\\s*${literal},\\s*${literal}\\s*,?\\s*\\)`, "g");
  const number = (text: string) => Number(text.replace(/_/g, ""));
  const pairs = rustConstBody(file, name).matchAll(pattern);
  return [...pairs].map((match) => [number(match[1]), number(match[2])]);
}
