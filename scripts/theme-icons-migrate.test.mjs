/**
 * 主题图标迁移脚本的单测：注释剥除不误吃代码、导入名统计、相对路径、超宽 import 按 prettier
 * 拆行、改写保留别名 / type / vi.mock 写法，以及登记表分段渲染与真实登记表一致。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareIconNames,
  formatImportLine,
  ICONS_DIR,
  iconsModuleSpecifier,
  importedIconNames,
  readCustomNames,
  readRegisteredNames,
  REGISTRY_SEGMENTS,
  renderRegistrySegment,
  rewriteLucideImports,
  stripComments,
} from "./theme-icons-migrate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRINT_WIDTH = 100;

test("stripComments：行注释里的 `api/*` 不会被当成块注释开头吃掉后面的 import", () => {
  const text = '// 见 api/* 下的封装\nimport { X } from "lucide-react";\n';
  assert.match(stripComments(text), /import \{ X \} from "lucide-react";/);
});

test("stripComments：字符串里的 // 与 /* 原样保留，块注释保留换行", () => {
  const text = 'const u = "https://a/*b";\n/* one\ntwo */ const k = 1;';
  const out = stripComments(text);
  assert.match(out, /"https:\/\/a\/\*b"/);
  assert.equal(out.split("\n").length, text.split("\n").length);
  assert.match(out, /const k = 1;/);
});

test("importedIconNames：别名取原名，type 导入与 LucideIcon / LucideProps 不算图标", () => {
  const text = [
    'import { Code as CodeIcon, X, type LucideIcon } from "lucide-react";',
    'import type { LucideProps } from "lucide-react";',
    '// import { Ghost } from "lucide-react";',
  ].join("\n");
  assert.deepEqual([...importedIconNames(text)].sort(), ["Code", "X"]);
});

test("iconsModuleSpecifier：按文件位置算相对路径，同目录补 ./", () => {
  assert.equal(iconsModuleSpecifier("src/shared/ui/AppModal.tsx"), "./icons");
  assert.equal(iconsModuleSpecifier("src/components/Chat/A.tsx"), "../../shared/ui/icons");
  assert.equal(iconsModuleSpecifier("src/App.tsx"), "./shared/ui/icons");
  assert.ok(ICONS_DIR.startsWith("src/"));
});

test("formatImportLine：不超宽原样返回，超宽按 prettier 一行一个名字", () => {
  const short = 'import { X } from "../../shared/ui/icons";';
  assert.equal(formatImportLine(short), short);
  const names = ["AlertTriangle", "ArrowDownToLine", "ChevronDown", "ChevronRight", "FileText"];
  const long = `import { ${names.join(", ")}, Loader2 } from "../../../shared/ui/icons";`;
  assert.ok(long.length > PRINT_WIDTH);
  const expected = [
    "import {",
    ...[...names, "Loader2"].map((n) => `  ${n},`),
    '} from "../../../shared/ui/icons";',
  ].join("\n");
  assert.equal(formatImportLine(long), expected);
});

test("formatImportLine：import type 保留关键字", () => {
  const typeNames = "LongTypeName, ".repeat(7);
  const long = `import type { ${typeNames}Last } from "../../shared/ui/icons";`;
  assert.ok(formatImportLine(long).startsWith("import type {\n"));
});

test("rewriteLucideImports：只换模块名，别名 / vi.mock / 动态 import 写法不变", () => {
  const text = [
    'import { Code as CodeIcon } from "lucide-react";',
    'vi.mock("lucide-react", async (importOriginal) => importOriginal());',
    'const { Puzzle } = await import("lucide-react");',
  ].join("\n");
  const out = rewriteLucideImports(text, "src/features/a/A.test.tsx");
  assert.equal(
    out,
    [
      'import { Code as CodeIcon } from "../../shared/ui/icons";',
      'vi.mock("../../shared/ui/icons", async (importOriginal) => importOriginal());',
      'const { Puzzle } = await import("../../shared/ui/icons");',
    ].join("\n"),
  );
});

test("rewriteLucideImports：没有 lucide-react 时原样返回，重复跑结果不变", () => {
  const text = 'import { X } from "../../shared/ui/icons";\n';
  assert.equal(rewriteLucideImports(text, "src/a/b/C.tsx"), text);
  const once = rewriteLucideImports('import { X } from "lucide-react";\n', "src/a/b/C.tsx");
  assert.equal(rewriteLucideImports(once, "src/a/b/C.tsx"), once);
});

test("compareIconNames 按码点排序（大写在小写前，与 THEMEABLE_ICON_NAMES 同序）", () => {
  assert.deepEqual(["b", "B", "A", "a"].sort(compareIconNames), ["A", "B", "a", "b"]);
});

test("真实登记表：每段都与 renderRegistrySegment 的输出逐字一致（没人手改）", () => {
  const all = [...readRegisteredNames({ includeCustom: false })].sort(compareIconNames);
  assert.ok(all.length > 0);
  // 自绘图标手工登记在 iconsCustom.ts，不得与分段里的 lucide 图标重名。
  for (const name of readCustomNames()) assert.ok(!all.includes(name), name);
  for (const seg of REGISTRY_SEGMENTS) {
    const names = all.filter((n) => n[0] >= seg.from && n[0] <= seg.to);
    const file = path.join(ROOT, ICONS_DIR, "registered", seg.file);
    assert.equal(fs.readFileSync(file, "utf-8"), renderRegistrySegment(seg, names), seg.file);
  }
});
