import assert from "node:assert/strict";
import test from "node:test";

import {
  corruptedLocalizedTextPaths,
  escapeNonAsciiJson,
  isAsciiText,
  isIgnoredPayloadArtifact,
} from "./plugin-text-integrity.mjs";

test("manifest serialization escapes every non-ASCII UTF-16 code unit", () => {
  const output = escapeNonAsciiJson('{"label":"简体中文","emoji":"🎙️"}\n');
  assert.match(output, /"label":"\\u7b80\\u4f53\\u4e2d\\u6587"/);
  assert.equal(isAsciiText(output), true);
  assert.deepEqual(JSON.parse(output), { label: "简体中文", emoji: "🎙️" });
});

test("localized text gate catches lossy question marks and replacement characters", () => {
  const manifest = {
    display_name: "Fun-ASR Studio",
    i18n: {
      languages: [
        {
          locale: "zh-CN",
          label: "????",
          display_name: "Fun-ASR 语音识别",
          description: "由 StablEdge 托管",
          workspaces: { main: { title: "Fun-ASR ��" } },
        },
      ],
    },
  };
  assert.deepEqual(corruptedLocalizedTextPaths(manifest), [
    "i18n.languages[0].label",
    "i18n.languages[0].workspaces.main.title",
  ]);
});

test("Python bytecode artifacts never enter plugin payloads", () => {
  assert.equal(isIgnoredPayloadArtifact("payload/companion/__pycache__/api.cpython-313.pyc"), true);
  assert.equal(isIgnoredPayloadArtifact("payload/companion/api.pyc"), true);
  assert.equal(isIgnoredPayloadArtifact("payload/companion/api.py"), false);
});
