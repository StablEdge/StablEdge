import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { resourceIssues, runMeLicensesCheck } from "./check-release-me-licenses.mjs";
import {
  BUNDLE_TARGET,
  COPIED_FILES,
  LICENSE_FILES,
  LICENSES_CONFIG_REL,
  STAGE_REL,
  STAGE_RESOURCE_KEY,
  groupByText,
  npmEntries,
  pipEntries,
  renderSection,
  rustEntries,
  stageCopies,
} from "./gen-third-party-licenses.mjs";

const goodConfig = () => ({ bundle: { resources: { [STAGE_RESOURCE_KEY]: BUNDLE_TARGET } } });

function tempRoot(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-licenses-"));
  fs.mkdirSync(path.join(root, "src-tauri"), { recursive: true });
  if (config) fs.writeFileSync(path.join(root, LICENSES_CONFIG_REL), JSON.stringify(config));
  return root;
}

test("仓库里的叠加配置映射齐全", () => {
  assert.deepEqual(runMeLicensesCheck(), []);
});

test("叠加配置不在、少资源映射都报出来", () => {
  assert.deepEqual(resourceIssues(goodConfig()), []);
  assert.match(resourceIssues({ bundle: { resources: {} } })[0], /bundle\.resources/);
  assert.match(resourceIssues({ bundle: { resources: ["x"] } })[0], /bundle\.resources/);
  assert.deepEqual(runMeLicensesCheck({ desktopRoot: tempRoot() }), [
    `${LICENSES_CONFIG_REL} 不存在`,
  ]);
  const bad = runMeLicensesCheck({ desktopRoot: tempRoot({ bundle: {} }) });
  assert.equal(bad.length, 1);
  assert.ok(bad[0].startsWith(LICENSES_CONFIG_REL));
});

test("暂存目录不在：平时放过，--require-files 时失败；在时四个文件都要有且不空", () => {
  const root = tempRoot(goodConfig());
  assert.deepEqual(runMeLicensesCheck({ desktopRoot: root }), []);
  assert.equal(runMeLicensesCheck({ desktopRoot: root, requireFiles: true }).length, 1);
  const stage = path.join(root, STAGE_REL);
  fs.mkdirSync(stage, { recursive: true });
  for (const name of LICENSE_FILES) fs.writeFileSync(path.join(stage, name), "text");
  fs.writeFileSync(path.join(stage, "NOTICE"), "");
  const issues = runMeLicensesCheck({ desktopRoot: root, requireFiles: true });
  assert.deepEqual(issues, [`${STAGE_REL}/NOTICE 缺或为空`]);
});

test("同一份原文只印一次，用到它的包排好序；没有原文的单列", () => {
  const entries = [
    { name: "b", version: "1", license: "MIT", text: "MIT text\r\n" },
    { name: "a", version: "2", license: "MIT", text: "MIT text" },
    { name: "a", version: "2", license: "MIT", text: "MIT text" },
    { name: "c", version: "3", license: "ISC", text: "" },
  ];
  const { groups, missing } = groupByText(entries);
  assert.deepEqual(groups, [{ text: "MIT text", license: "MIT", users: ["a 2", "b 1"] }]);
  assert.deepEqual(
    missing.map((m) => m.name),
    ["c"],
  );
  const text = renderSection("T", entries);
  assert.equal(text.split("MIT text").length, 2);
  assert.match(text, /c 3: ISC/);
});

test("三种来源的 JSON 都换成同一种条目；Rust 的 vendor 路径依赖照样算第三方", () => {
  const about = {
    licenses: [
      {
        id: "MIT",
        text: "m",
        used_by: [
          { crate: { name: "serde", version: "1.0.0", source: "registry+x" } },
          { crate: { name: "tao", version: "0.34.0", source: null } },
        ],
      },
    ],
  };
  assert.deepEqual(rustEntries(about), [
    { name: "serde", version: "1.0.0", license: "MIT", text: "m" },
    { name: "tao", version: "0.34.0", license: "MIT", text: "m" },
  ]);
  const npm = npmEntries(
    { "@scope/pkg@1.2.3": { licenses: ["MIT", "ISC"], licenseFile: "x" } },
    () => "t",
  );
  assert.deepEqual(npm, [
    { name: "@scope/pkg", version: "1.2.3", license: "MIT OR ISC", text: "t" },
  ]);
  const pip = pipEntries([
    { Name: "p", Version: "1", License: "BSD", LicenseText: "l", NoticeText: "UNKNOWN" },
  ]);
  assert.deepEqual(pip, [{ name: "p", version: "1", license: "BSD", text: "l" }]);
  const pip6 = pipEntries([
    { Name: "q", Version: "2", License: "MIT", LicenseTexts: ["a", "b"], NoticeTexts: ["n"] },
    { Name: "stabledge-mh", Version: "0.1", License: "x", LicenseTexts: ["own"] },
  ]);
  assert.deepEqual(pip6, [{ name: "q", version: "2", license: "MIT", text: "a\n\nb\n\nn" }]);
});

test("现成的三份按顺序取第一个存在的源", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "me-licenses-src-"));
  for (const [, sources] of COPIED_FILES) {
    const last = path.join(root, sources[sources.length - 1]);
    fs.mkdirSync(path.dirname(last), { recursive: true });
    fs.writeFileSync(last, sources[sources.length - 1]);
  }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "me-licenses-out-"));
  stageCopies(root, stage);
  for (const [name, sources] of COPIED_FILES) {
    const copied = fs.readFileSync(path.join(stage, name), "utf8");
    assert.equal(copied, sources[sources.length - 1]);
  }
});
