// check-brand-literals 的单测：glob、注释 / 测试代码跳过、白名单解析与对照、在临时仓库上跑 main。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import { ALLOWLIST_DIR } from "./brand/constants.mjs";
import { findLiterals, globToRegExp, scopedFiles } from "./brand/literals.mjs";
import { LANG } from "./check-vendor-literals-lexer.mjs";
import { categoryStats, compare, main, parseAllowlist } from "./check-brand-literals.mjs";

const NAME = "StablEdge";
const tempRoots = [];
after(() => tempRoots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "brand-literals-"));
  tempRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

const entry = (file, match, category = "identity") => ({ file, match, category, reason: "r" });
const silently = (fn) => {
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    Object.assign(console, { log, error });
  }
};

describe("globToRegExp", () => {
  test("** 跨目录且可匹配零层，* 不跨 /，? 单字符，点号按字面", () => {
    assert.ok(globToRegExp("src/**").test("src/a/b.ts"));
    assert.ok(globToRegExp("src/**/x.rs").test("src/x.rs"));
    assert.ok(globToRegExp("tui/src/ui/*.rs").test("tui/src/ui/status.rs"));
    assert.equal(globToRegExp("tui/src/ui/*.rs").test("tui/src/ui/a/status.rs"), false);
    assert.ok(globToRegExp("a?.ts").test("ab.ts"));
    assert.equal(globToRegExp("a.ts").test("abts"), false);
  });
});

describe("findLiterals", () => {
  test("TS：注释不算，字符串与标识符算，同一行只算一次", () => {
    const source = `// ${NAME}\n/* ${NAME} */\nconst a = "${NAME} ${NAME}";\nconst ${NAME}X = 1;\n`;
    assert.deepEqual(
      findLiterals(source, LANG.TS).map((hit) => hit.line),
      [3, 4],
    );
  });

  test("Rust：文档注释与 #[cfg(test)] 模块不算", () => {
    const source = [
      `//! ${NAME}`,
      `const A: &str = "${NAME}";`,
      "#[cfg(test)]",
      "mod tests {",
      `    const B: &str = "${NAME}";`,
      "}",
      "",
    ].join("\n");
    assert.deepEqual(
      findLiterals(source, LANG.RUST).map((hit) => hit.line),
      [2],
    );
  });

  test("Python：# 注释与 docstring 不算", () => {
    const source = `def f():\n    """${NAME} doc"""\n    # ${NAME}\n    return "${NAME}"\n`;
    assert.deepEqual(
      findLiterals(source, LANG.PYTHON).map((hit) => hit.line),
      [4],
    );
  });

  test("大小写敏感：小写的身份层写法不算", () => {
    assert.deepEqual(findLiterals('const a = "stabledge://x/.stabledge";\n', LANG.TS), []);
  });
});

describe("scopedFiles", () => {
  test("跳过测试文件、文案目录、生成物、skip 与非源码扩展名", () => {
    const root = tempRepo({
      "src/a.ts": "",
      "src/a.test.ts": "",
      "src/__tests__/b.ts": "",
      "src/i18n/locales/zh-CN/x.ts": "",
      "src/generated/brand.ts": "",
      "src/skipped/c.ts": "",
      "src/d.json": "",
      "src/e.rs": "",
      "src/tests.rs": "",
    });
    assert.deepEqual(scopedFiles(root, ["src/**"], ["src/skipped/**"]), ["src/a.ts", "src/e.rs"]);
  });
});

describe("parseAllowlist / compare", () => {
  test("结构不对、category 不在清单里都报出来", () => {
    assert.equal(parseAllowlist([], "x").problems.length, 1);
    const parsed = parseAllowlist(
      { scope: [], entries: [entry("a", "b", "nope"), { file: "a" }] },
      "x",
    );
    assert.equal(parsed.problems.length, 3);
    assert.equal(parsed.entries.length, 0);
  });

  test("命中按 file glob + match 子串对照；未覆盖的命中、没用上的条目分别列出", () => {
    const { entries } = parseAllowlist(
      { scope: ["src/**"], entries: [entry("src/*.ts", "DIR"), entry("src/z.ts", "nothing")] },
      "x",
    );
    const hits = [
      { file: "src/a.ts", line: 1, text: `const DIR = "${NAME}";` },
      { file: "src/a.ts", line: 2, text: `const T = "${NAME}";` },
      { file: "src/sub/b.ts", line: 1, text: `const DIR = "${NAME}";` },
    ];
    const result = compare(hits, entries);
    assert.equal(result.covered, 1);
    assert.deepEqual(
      result.unlisted.map((hit) => `${hit.file}:${hit.line}`),
      ["src/a.ts:2", "src/sub/b.ts:1"],
    );
    assert.deepEqual(
      result.unused.map((item) => item.match),
      ["nothing"],
    );
    assert.equal(categoryStats(entries).identity, 2);
  });
});

describe("main", () => {
  const allowlist = (entries) => ({
    [`${ALLOWLIST_DIR}/core.json`]: { scope: ["src/**"], skip: [], entries },
  });

  test("未登记的命中 → 退出码 1；登记后 → 0", () => {
    const files = { "src/a.ts": `export const DIR = "${NAME}";\n` };
    assert.equal(
      silently(() => main([], tempRepo({ ...files, ...allowlist([]) }))),
      1,
    );
    const listed = allowlist([entry("src/a.ts", "DIR")]);
    assert.equal(
      silently(() => main([], tempRepo({ ...files, ...listed }))),
      0,
    );
  });

  test("白名单不合法 → 退出码 1", () => {
    assert.equal(
      silently(() => main([], tempRepo(allowlist([{ file: "a" }])))),
      1,
    );
  });

  test("仓库当前状态：0 条未登记", () => {
    assert.equal(
      silently(() => main([])),
      0,
    );
  });
});
