/**
 * 主题图标名单 codegen 的单测：渲染格式（排序、登记顺序、末尾换行）与入库产物逐字一致，
 * 产物里的名字 / 图标位与前端登记表、iconSlots.ts 同源。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ICON_SLOTS_FILE, parseIconSlots } from "./check-theme-icons.mjs";
import {
  GENERATED_NOTE,
  ICON_NAMES_OUTPUT,
  ICON_NAMES_VERSION,
  renderIconNames,
} from "./theme-icons-codegen.mjs";
import { readRegisteredNames } from "./theme-icons-migrate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf-8");

test("renderIconNames：名字按码点排序、图标位保持登记顺序、以换行结尾", () => {
  const out = renderIconNames(new Set(["X", "Activity", "ArrowUp"]), ["nav.chat", "modal.close"]);
  assert.ok(out.endsWith("}\n"));
  const parsed = JSON.parse(out);
  assert.equal(parsed.$comment, GENERATED_NOTE);
  assert.equal(parsed.version, ICON_NAMES_VERSION);
  assert.deepEqual(parsed.names, ["Activity", "ArrowUp", "X"]);
  assert.deepEqual(parsed.slots, ["nav.chat", "modal.close"]);
});

test("入库的 protocol/theme/icon-names.json 与当前登记表重新渲染的结果逐字一致", () => {
  const slotIds = parseIconSlots(read(ICON_SLOTS_FILE)).map((s) => s.id);
  assert.equal(read(ICON_NAMES_OUTPUT), renderIconNames(readRegisteredNames(), slotIds));
});
