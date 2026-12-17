import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUNDLED_LICENSE_RULES,
  GIT_LICENSE_FILES,
  GIT_RESOURCE_DIR,
  NODE_LICENSE_FILES,
  NODE_RESOURCE_DIR,
  PYTHON_LICENSE_FILES,
  PYTHON_RESOURCE_DIR,
  REASON_PROBE,
  REASON_TEST,
  RIPGREP_LICENSE_FILES,
  RIPGREP_RESOURCE_DIR,
  RUNTIME_PLACEHOLDER_FILES,
  TAURI_DIR_NAME,
  TAURI_MAIN_CONFIG_FILE_NAME,
  forbiddenReason,
  runReleaseResourcesCheck,
  workerImportClosure,
} from "./check-release-resources.mjs";
import {
  globToRegExp,
  readResourceEntries,
  resolveResourceEntry,
  toPosix,
} from "./tauri-resources.mjs";

/** 夹具里的 office-worker：运行时 worker → a → b，外加测试、夹具、快照、探针与依赖。 */
const WORKER_FILES = {
  "office-worker/worker.mjs": 'import { a } from "./a.mjs";\nexport const w = a;\n',
  "office-worker/a.mjs": 'export * from "./b.mjs";\nexport const a = 1;\n',
  "office-worker/b.mjs": "export const b = 2;\n",
  "office-worker/package.json": '{ "type": "module" }\n',
  "office-worker/a.test.mjs": 'import { a } from "./a.mjs";\n',
  "office-worker/test-fixtures.mjs": "export const fixture = 1;\n",
  "office-worker/__snapshots__/a.test.mjs.snap": "snap\n",
  "office-worker/probes/p.mjs": "export const probe = 1;\n",
  "office-worker/probes/fidelity/run_all.py": "print(1)\n",
  "office-worker/node_modules/jszip/index.js": "module.exports = {};\n",
};

/** 新写法：运行时模块逐个列出，node_modules 整目录映射。 */
const GOOD_RESOURCES = {
  "../office-worker/node_modules/": "office-worker/node_modules/",
  "../office-worker/package.json": "office-worker/package.json",
  "../office-worker/worker.mjs": "office-worker/worker.mjs",
  "../office-worker/a.mjs": "office-worker/a.mjs",
  "../office-worker/b.mjs": "office-worker/b.mjs",
};

/** 夹具里随包 ripgrep 的二进制文件名。 */
const RIPGREP_BINARY = "rg.exe";
/** 在新写法上加 ripgrep 整目录映射（和 tauri.conf.json 的写法一致）。 */
const WITH_RIPGREP = { ...GOOD_RESOURCES, "resources/ripgrep/": "ripgrep/" };

/** 随包 ripgrep 夹具：按文件名在 ripgrep 资源目录下各建一个文件。 */
function ripgrepFiles(names) {
  return Object.fromEntries(names.map((name) => [`${RIPGREP_RESOURCE_DIR}/${name}`, "x\n"]));
}

/** 随包运行时的三条规则（便携 git、Node.js、Python）；目录都在 src-tauri/resources/ 下。 */
const RUNTIME_RULES = BUNDLED_LICENSE_RULES.filter((rule) => rule.dir !== RIPGREP_RESOURCE_DIR);
/** 夹具里代表「运行时本体」的文件：放在子目录里，文件名不含任何许可文件名。 */
const RUNTIME_PAYLOAD = "bin/runtime.bin";

/** 运行时目录在 tauri 配置里的整目录映射（和 tauri.conf.json 的写法一致）。 */
function runtimeMapping(rule) {
  const name = path.posix.basename(rule.dir);
  return { [`resources/${name}/`]: `${name}/` };
}

/** 运行时夹具：在规则目录下按相对路径各建一个文件。 */
function runtimeFiles(rule, names) {
  return Object.fromEntries(names.map((name) => [`${rule.dir}/${name}`, "x\n"]));
}

function writeFile(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
}

/**
 * 建一个临时仓库根：office-worker 夹具 + src-tauri 下的若干 tauri 配置，跑完即删。
 * extraFiles 是额外要建的文件（相对仓库根的路径 → 内容）。
 */
function runWithConfigs(configs, extraFiles = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-resources-"));
  try {
    const files = { ...WORKER_FILES, ...extraFiles };
    for (const [rel, content] of Object.entries(files)) writeFile(root, rel, content);
    for (const [name, resources] of Object.entries(configs)) {
      writeFile(root, path.join("src-tauri", name), JSON.stringify({ bundle: { resources } }));
    }
    const result = runReleaseResourcesCheck({ desktopRoot: root });
    return { ...result, text: result.lines.join("\n") };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("新写法（只列运行时模块 + node_modules）通过", () => {
  const r = runWithConfigs({ "tauri.conf.json": GOOD_RESOURCES });
  assert.equal(r.exitCode, 0, r.text);
});

test("整目录映射 ../office-worker/ 被拦：带进探针与测试文件", () => {
  const r = runWithConfigs({ "tauri.conf.json": { "../office-worker/": "office-worker/" } });
  assert.equal(r.exitCode, 1);
  assert.ok(r.text.includes(REASON_PROBE), r.text);
  assert.ok(r.text.includes(REASON_TEST), r.text);
  assert.match(r.text, /office-worker\/probes\/p\.mjs/);
  assert.match(r.text, /a\.test\.mjs/);
});

test("含 probes 的 glob 被拦", () => {
  for (const glob of ["../office-worker/probes/*.mjs", "../office-worker/probes/**/*"]) {
    const r = runWithConfigs({
      "tauri.conf.json": { ...GOOD_RESOURCES, [glob]: "office-worker/probes/" },
    });
    assert.equal(r.exitCode, 1, glob);
    assert.match(r.text, /probes/, glob);
  }
});

test("跨目录 glob 扫到 probes 也被拦", () => {
  const r = runWithConfigs({
    "tauri.conf.json": { ...GOOD_RESOURCES, "../office-worker/**/*.mjs": "office-worker/" },
  });
  assert.equal(r.exitCode, 1);
  assert.ok(r.text.includes(REASON_PROBE), r.text);
});

test("probes 路径即使磁盘上没有文件也按键名拦", () => {
  const r = runWithConfigs({
    "tauri.conf.json": { ...GOOD_RESOURCES, "../office-worker/probes/missing/*.mjs": "x/" },
  });
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /probes\/missing/);
});

test("*.mjs glob 带进 *.test.mjs 与 test-fixtures.mjs 被拦", () => {
  const r = runWithConfigs({
    "tauri.conf.json": { ...GOOD_RESOURCES, "../office-worker/*.mjs": "office-worker/" },
  });
  assert.equal(r.exitCode, 1);
  assert.ok(r.text.includes(REASON_TEST), r.text);
  assert.match(r.text, /a\.test\.mjs/);
});

test("tauri.*.conf.json 覆盖文件同样检查（映射与数组两种写法）", () => {
  const mapped = runWithConfigs({
    "tauri.conf.json": GOOD_RESOURCES,
    "tauri.windows.conf.json": { "../office-worker/probes/": "office-worker/probes/" },
  });
  assert.equal(mapped.exitCode, 1);
  assert.match(mapped.text, /tauri\.windows\.conf\.json/);
  const listed = runWithConfigs({
    "tauri.conf.json": GOOD_RESOURCES,
    "tauri.release.conf.json": ["../office-worker/a.test.mjs"],
  });
  assert.equal(listed.exitCode, 1);
  assert.match(listed.text, /tauri\.release\.conf\.json/);
});

test("漏列 worker 运行时模块或 node_modules 映射被拦", () => {
  const withoutB = { ...GOOD_RESOURCES };
  delete withoutB["../office-worker/b.mjs"];
  const missingModule = runWithConfigs({ "tauri.conf.json": withoutB });
  assert.equal(missingModule.exitCode, 1);
  assert.match(missingModule.text, /b\.mjs/);

  const withoutDeps = { ...GOOD_RESOURCES };
  delete withoutDeps["../office-worker/node_modules/"];
  const missingDeps = runWithConfigs({ "tauri.conf.json": withoutDeps });
  assert.equal(missingDeps.exitCode, 1);
  assert.match(missingDeps.text, /node_modules/);
});

test("forbiddenReason：探针、测试、夹具与快照拦，node_modules 内部同名文件不按夹具判", () => {
  assert.equal(forbiddenReason("office-worker/probes/x.mjs", "office-worker/x.mjs"), REASON_PROBE);
  assert.equal(forbiddenReason("office-worker/x.mjs", "office-worker/probes/x.mjs"), REASON_PROBE);
  assert.equal(forbiddenReason("office-worker/a.test.mjs", "office-worker/a.mjs"), REASON_TEST);
  assert.equal(forbiddenReason("office-worker/test-fixtures.mjs", "w/t.mjs"), REASON_TEST);
  assert.equal(forbiddenReason("office-worker/__snapshots__/a.snap", "w/a.snap"), REASON_TEST);
  const dep = "office-worker/node_modules/pkg/test-fixtures.mjs";
  assert.equal(forbiddenReason(dep, dep), null);
  assert.equal(forbiddenReason("office-worker/worker.mjs", "office-worker/worker.mjs"), null);
});

test("glob 与 resources 读取的边界", () => {
  assert.ok(globToRegExp("*.mjs").test("a.mjs"));
  assert.ok(!globToRegExp("*.mjs").test("x/a.mjs"));
  assert.ok(globToRegExp("**/*.mjs").test("x/y/a.mjs"));
  assert.ok(globToRegExp("**/*.mjs").test("a.mjs"));
  assert.deepEqual(readResourceEntries({ bundle: { resources: { a: "b", c: null } } }), [
    { source: "a", target: "b" },
  ]);
  assert.deepEqual(readResourceEntries({}), []);
});

test("许可文件清单：ripgrep 自己的三份加静态编入的 PCRE2 的一份", () => {
  const expected = ["COPYING", "LICENSE-MIT", "UNLICENSE", "LICENCE-PCRE2"];
  assert.deepEqual([...RIPGREP_LICENSE_FILES], expected);
});

// 原用例名「带了 ripgrep 且三份许可文件齐全通过」：清单加了 PCRE2 后不止三份，只改名，断言没动。
test("带了 ripgrep 且许可文件齐全通过", () => {
  const files = ripgrepFiles([RIPGREP_BINARY, ...RIPGREP_LICENSE_FILES]);
  const r = runWithConfigs({ "tauri.conf.json": WITH_RIPGREP }, files);
  assert.equal(r.exitCode, 0, r.text);
});

test("带了 ripgrep 却缺任一许可文件被拦，只报缺的那份", () => {
  for (const absent of RIPGREP_LICENSE_FILES) {
    const present = RIPGREP_LICENSE_FILES.filter((name) => name !== absent);
    const files = ripgrepFiles([RIPGREP_BINARY, ...present]);
    const r = runWithConfigs({ "tauri.conf.json": WITH_RIPGREP }, files);
    assert.equal(r.exitCode, 1, absent);
    assert.ok(r.text.includes(`${RIPGREP_RESOURCE_DIR}/${absent}`), r.text);
    for (const name of present) {
      assert.ok(!r.text.includes(`${RIPGREP_RESOURCE_DIR}/${name}`), r.text);
    }
  }
});

test("许可文件在磁盘上但没进包同样被拦，覆盖配置也查", () => {
  const files = ripgrepFiles([RIPGREP_BINARY, ...RIPGREP_LICENSE_FILES]);
  const onlyBinary = { "resources/ripgrep/rg.exe": "ripgrep/rg.exe" };
  const main = runWithConfigs({ "tauri.conf.json": { ...GOOD_RESOURCES, ...onlyBinary } }, files);
  assert.equal(main.exitCode, 1);
  for (const name of RIPGREP_LICENSE_FILES) {
    assert.ok(main.text.includes(`${RIPGREP_RESOURCE_DIR}/${name}`), main.text);
  }
  const overlay = runWithConfigs(
    { "tauri.conf.json": GOOD_RESOURCES, "tauri.linux.conf.json": onlyBinary },
    files,
  );
  assert.equal(overlay.exitCode, 1);
  assert.match(overlay.text, /tauri\.linux\.conf\.json 带了 ripgrep/);
});

test("配置没带 ripgrep 时不要求许可文件", () => {
  const r = runWithConfigs({ "tauri.conf.json": GOOD_RESOURCES }, ripgrepFiles([RIPGREP_BINARY]));
  assert.equal(r.exitCode, 0, r.text);
});

// 原用例名「仓库主配置把随包 ripgrep 的三份许可文件打进包」：同上，只改名，断言没动。
test("仓库主配置把随包 ripgrep 的全部许可文件打进包", () => {
  const desktopRoot = path.resolve(import.meta.dirname, "..");
  const tauriDir = path.join(desktopRoot, TAURI_DIR_NAME);
  const configPath = path.join(tauriDir, TAURI_MAIN_CONFIG_FILE_NAME);
  const entries = readResourceEntries(JSON.parse(fs.readFileSync(configPath, "utf-8")));
  const resolved = entries.flatMap((entry) => resolveResourceEntry(entry, tauriDir));
  const bundled = new Set(resolved.map((r) => toPosix(path.relative(desktopRoot, r.source))));
  for (const name of RIPGREP_LICENSE_FILES) {
    assert.ok(bundled.has(`${RIPGREP_RESOURCE_DIR}/${name}`), name);
  }
});

test("许可规则表：ripgrep 加便携 git、Node.js、Python 三个运行时", () => {
  const table = BUNDLED_LICENSE_RULES.map((rule) => [rule.dir, [...rule.files]]);
  assert.deepEqual(table, [
    [RIPGREP_RESOURCE_DIR, [...RIPGREP_LICENSE_FILES]],
    [GIT_RESOURCE_DIR, [...GIT_LICENSE_FILES]],
    [NODE_RESOURCE_DIR, [...NODE_LICENSE_FILES]],
    [PYTHON_RESOURCE_DIR, [...PYTHON_LICENSE_FILES]],
  ]);
  assert.deepEqual([...GIT_LICENSE_FILES], ["LICENSE.txt"]);
  assert.deepEqual([...NODE_LICENSE_FILES], ["LICENSE"]);
  assert.deepEqual([...PYTHON_LICENSE_FILES], ["LICENSE.txt"]);
  assert.equal(RUNTIME_RULES.length, 3);
  for (const rule of RUNTIME_RULES) {
    assert.deepEqual([...rule.placeholders], [...RUNTIME_PLACEHOLDER_FILES], rule.name);
  }
});

test("带了运行时且许可文件齐全通过", () => {
  for (const rule of RUNTIME_RULES) {
    const names = [RUNTIME_PAYLOAD, ...RUNTIME_PLACEHOLDER_FILES, ...rule.files];
    const files = runtimeFiles(rule, names);
    const r = runWithConfigs(
      { "tauri.conf.json": { ...GOOD_RESOURCES, ...runtimeMapping(rule) } },
      files,
    );
    assert.equal(r.exitCode, 0, `${rule.name}\n${r.text}`);
  }
});

test("带了运行时却缺许可文件被拦，报出是哪个运行时、缺哪个文件", () => {
  for (const rule of RUNTIME_RULES) {
    const files = runtimeFiles(rule, [RUNTIME_PAYLOAD, ...RUNTIME_PLACEHOLDER_FILES]);
    const r = runWithConfigs(
      { "tauri.conf.json": { ...GOOD_RESOURCES, ...runtimeMapping(rule) } },
      files,
    );
    assert.equal(r.exitCode, 1, rule.name);
    assert.ok(r.text.includes(`带了 ${rule.name} 却没带它的许可文件`), r.text);
    for (const name of rule.files) assert.ok(r.text.includes(`${rule.dir}/${name}`), r.text);
    for (const other of RUNTIME_RULES.filter((x) => x !== rule)) {
      assert.ok(!r.text.includes(`带了 ${other.name} `), r.text);
    }
  }
});

test("运行时目录里只有入库的占位说明时不要求许可文件", () => {
  const mappings = Object.assign({}, ...RUNTIME_RULES.map(runtimeMapping));
  const files = Object.assign(
    {},
    ...RUNTIME_RULES.map((rule) => runtimeFiles(rule, RUNTIME_PLACEHOLDER_FILES)),
  );
  const r = runWithConfigs({ "tauri.conf.json": { ...GOOD_RESOURCES, ...mappings } }, files);
  assert.equal(r.exitCode, 0, r.text);
});

test("运行时许可文件在磁盘上但没进包同样被拦，覆盖配置也查；没映射目录则不要求", () => {
  for (const rule of RUNTIME_RULES) {
    const files = runtimeFiles(rule, [RUNTIME_PAYLOAD, ...rule.files]);
    const name = path.posix.basename(rule.dir);
    const onlyPayload = { [`resources/${name}/${RUNTIME_PAYLOAD}`]: `${name}/${RUNTIME_PAYLOAD}` };
    const overlay = runWithConfigs(
      { "tauri.conf.json": GOOD_RESOURCES, "tauri.linux.conf.json": onlyPayload },
      files,
    );
    assert.equal(overlay.exitCode, 1, rule.name);
    assert.ok(overlay.text.includes(`tauri.linux.conf.json 带了 ${rule.name} `), overlay.text);
    const unmapped = runWithConfigs({ "tauri.conf.json": GOOD_RESOURCES }, files);
    assert.equal(unmapped.exitCode, 0, `${rule.name}\n${unmapped.text}`);
  }
});

test("仓库当前配置通过，且 worker 闭包含入口与 worker-errors", () => {
  const r = runReleaseResourcesCheck();
  assert.equal(r.exitCode, 0, r.lines.join("\n"));
  const closure = workerImportClosure(path.resolve(import.meta.dirname, "..", "office-worker"));
  assert.ok(closure.includes("worker.mjs"));
  assert.ok(closure.includes("worker-errors.mjs"));
});
