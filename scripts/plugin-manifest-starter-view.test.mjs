import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_STARTER_VIEW_LABEL_CHARS,
  MAX_STARTER_VIEW_REF_BYTES,
  STARTER_VIEW_MAX_HEIGHT,
  STARTER_VIEW_MAX_WIDTH,
  STARTER_VIEW_MIN_HEIGHT,
  STARTER_VIEW_MIN_WIDTH,
  validateStarterViews,
} from "./plugin-manifest-chat-chips.mjs";

const ICON = "payload/resources/view.png";
const FILES = { [ICON]: "a".repeat(64) };
const WORKSPACE = "main";

function collect(view, i18n) {
  const errors = [];
  const contributions = {
    workspaces: [{ id: WORKSPACE }],
    starter_cards: [{ id: "today", label: "Today", view }],
  };
  validateStarterViews(contributions, FILES, i18n, (code, field, message) =>
    errors.push({ code, field, message }),
  );
  return errors;
}

test("示例卡查看：完整与最简声明都不报错，没声明 view 也不报错", () => {
  assert.deepEqual(collect(undefined), []);
  assert.deepEqual(collect({ workspace: WORKSPACE }), []);
  const full = {
    workspace: WORKSPACE,
    label: "查".repeat(MAX_STARTER_VIEW_LABEL_CHARS),
    icon: ICON,
    ref: "r".repeat(MAX_STARTER_VIEW_REF_BYTES),
    size: { width: STARTER_VIEW_MAX_WIDTH, height: STARTER_VIEW_MIN_HEIGHT },
  };
  assert.deepEqual(collect(full), []);
});

test("示例卡查看：任一项不合规都报 PLUGIN_MANIFEST_INVALID", () => {
  const rejected = [
    { workspace: "absent" },
    {},
    { workspace: WORKSPACE, extra: true },
    { workspace: WORKSPACE, label: "   " },
    { workspace: WORKSPACE, label: "查".repeat(MAX_STARTER_VIEW_LABEL_CHARS + 1) },
    { workspace: WORKSPACE, label: "a\u0007b" },
    { workspace: WORKSPACE, ref: "字".repeat(MAX_STARTER_VIEW_REF_BYTES / 2) },
    { workspace: WORKSPACE, ref: "a\nb" },
    { workspace: WORKSPACE, icon: "payload/resources/missing.png" },
    { workspace: WORKSPACE, icon: "payload/../view.png" },
    { workspace: WORKSPACE, size: { width: STARTER_VIEW_MIN_WIDTH - 1, height: 300 } },
    { workspace: WORKSPACE, size: { width: 400, height: STARTER_VIEW_MAX_HEIGHT + 1 } },
    { workspace: WORKSPACE, size: { width: 400 } },
    "main",
  ];
  for (const view of rejected) {
    const errors = collect(view);
    assert.equal(errors.length, 1, JSON.stringify(view));
    assert.equal(errors[0].code, "PLUGIN_MANIFEST_INVALID");
    assert.equal(errors[0].field, "contributions.starter_cards.today.view");
  }
});

test("示例卡查看：i18n view_label 不合规报 PLUGIN_I18N_INVALID", () => {
  const i18n = (viewLabel) => ({
    languages: [
      { locale: "zh-CN", starter_cards: { today: { label: "今天", view_label: viewLabel } } },
    ],
  });
  assert.deepEqual(collect({ workspace: WORKSPACE }, i18n("看看")), []);
  const errors = collect({ workspace: WORKSPACE }, i18n(""));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "PLUGIN_I18N_INVALID");
});
