import assert from "node:assert/strict";
import test from "node:test";

import { validateChatChipReferences } from "./plugin-manifest-chat-chips.mjs";

const FILES = { "payload/chips/icon.svg": "a".repeat(64), "payload/chips/doc.md": "b".repeat(64) };

function collect(contributions, files = FILES) {
  const errors = [];
  validateChatChipReferences(contributions, files, (code, field, message) =>
    errors.push({ code, field, message }),
  );
  return errors;
}

test("对话包裹：合法声明和 insert 卡不报错", () => {
  const errors = collect({
    workspaces: [{ id: "main" }],
    chat_chips: [
      {
        id: "report",
        title: "周报",
        icon: "payload/chips/icon.svg",
        content: { text: "写周报", files: ["payload/chips/doc.md"] },
        open: { kind: "workspace", id: "main" },
      },
      { id: "plain", title: "无资源" },
    ],
    starter_cards: [{ id: "c1", action: "insert", chip: "report" }],
  });
  assert.deepEqual(errors, []);
});

test("对话包裹：越界、不在 files 的路径报 PLUGIN_CHAT_CHIP_RESOURCE_INVALID", () => {
  for (const path of ["payload/../x", "payload\\chips\\icon.svg", "https://x/y.png", "payload/x"]) {
    const errors = collect({ chat_chips: [{ id: "c", title: "t", icon: path }] });
    assert.equal(errors.length, 1, path);
    assert.equal(errors[0].code, "PLUGIN_CHAT_CHIP_RESOURCE_INVALID");
  }
});

test("对话包裹：open 指向不存在或 none 带 id 都报错", () => {
  const errors = collect({
    chat_chips: [
      { id: "a", title: "t", open: { kind: "window", id: "missing" } },
      { id: "b", title: "t", open: { kind: "none", id: "main" } },
    ],
  });
  assert.deepEqual(
    errors.map((error) => error.field),
    ["contributions.chat_chips.a.open", "contributions.chat_chips.b.open"],
  );
});

test("对话包裹：insert 卡引用未声明的 chip、非 insert 卡带 chip 都报错", () => {
  const errors = collect({
    chat_chips: [{ id: "a", title: "t" }],
    starter_cards: [
      { id: "x", action: "insert", chip: "missing" },
      { id: "y", action: "insert" },
      { id: "z", action: "fill", chip: "a" },
    ],
  });
  assert.equal(errors.length, 3);
  assert.ok(errors.every((error) => error.code === "PLUGIN_MANIFEST_INVALID"));
});
