/**
 * 主题图标门禁的单测：lucide-icons-only 的正反例（注释、测试里的 vi.mock、动态 import），
 * 图标位对账的四类违规与豁免表，以及真实 iconSlots.ts 能解析出 60 个位且默认图标都已登记。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  evaluateIconSlots,
  evaluateLucideImports,
  findLucideReferences,
  ICON_SLOT_BYPASS_ALLOW,
  ICON_SLOTS_FILE,
  isIconsModule,
  parseIconSlots,
  RULE,
  scanSlotUsage,
} from "./check-theme-icons.mjs";
import { readRegisteredNames } from "./theme-icons-migrate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 0.4.6 截图框选工具条加了 7 个 SCREENSHOT_* 位（随主题换图标），60 → 67。 */
const EXPECTED_SLOT_COUNT = 68;

const SLOTS_TEXT = [
  "export const ICON_SLOT = {",
  '  NAV_SETTINGS: "nav.settings",',
  '  MODAL_CLOSE: "modal.close",',
  "} as const;",
  "const S = ICON_SLOT;",
  "export const ICON_SLOT_DEFAULTS = {",
  '  [S.NAV_SETTINGS]: { icon: "Settings", size: "lg", colored: true },',
  '  [S.MODAL_CLOSE]: { icon: "X", size: "md", colored: false },',
  "};",
].join("\n");

const MOUNT_BOTH = {
  file: "src/a/Mounts.tsx",
  text: [
    'import { ICON_SLOT, SlotIcon } from "../shared/ui/icons";',
    "export const A = () => <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />;",
    "export const B = () => <SlotIcon slot={ICON_SLOT.MODAL_CLOSE} />;",
  ].join("\n"),
};

function rules(problems) {
  return problems.map((p) => p.rule).sort();
}

test("lucide-icons-only：import / export from / 动态 import / vi.mock / 子路径都算", () => {
  const text = [
    'import { X } from "lucide-react";',
    'export { Check } from "lucide-react";',
    'const mod = await import("lucide-react");',
    'vi.mock("lucide-react", async (orig) => orig());',
    "import { Icon } from 'lucide-react/dynamic';",
  ].join("\n");
  assert.deepEqual(findLucideReferences(text), [1, 2, 3, 4, 5]);
});

test("lucide-icons-only：注释里提到、或只是包含这个词的其他模块名不算", () => {
  const text = [
    '// 以前从 "lucide-react" 导入',
    '/* import { X } from "lucide-react"; */',
    'import { X } from "../shared/ui/icons";',
    'import foo from "lucide-react-extra";',
  ].join("\n");
  assert.deepEqual(findLucideReferences(text), []);
});

test("lucide-icons-only：icons 目录内放行，目录外（含测试文件）报错", () => {
  const bad = 'import { X } from "lucide-react";';
  const problems = evaluateLucideImports([
    { file: "src/shared/ui/icons/registered/iconsSZ.ts", text: bad },
    { file: "src/shared/ui/iconsExtra.ts", text: bad },
    { file: "src/features/a/A.test.tsx", text: bad },
  ]);
  const found = problems.map((p) => [p.file, p.rule]);
  const expected = [
    ["src/shared/ui/iconsExtra.ts", RULE.LUCIDE_ONLY],
    ["src/features/a/A.test.tsx", RULE.LUCIDE_ONLY],
  ];
  assert.deepEqual(found, expected);
});

test("isIconsModule 按解析后的路径判断，不按字符串结尾", () => {
  assert.equal(isIconsModule("src/shared/ui/AppModal.tsx", "./icons"), true);
  assert.equal(isIconsModule("src/a/b/C.tsx", "../../shared/ui/icons"), true);
  assert.equal(isIconsModule("src/a/b/C.tsx", "../../shared/ui/icons/index"), true);
  assert.equal(isIconsModule("src/a/b/C.tsx", "../../assets/icons"), false);
  assert.equal(isIconsModule("src/a/b/C.tsx", "lucide-react"), false);
});

test("scanSlotUsage：引用、字面量 slot、从 icons 导入的值名字（type 导入不算）", () => {
  const usage = scanSlotUsage(
    [
      'import { ICON_SLOT, SlotIcon, X as Close, type LucideIcon } from "../shared/ui/icons";',
      'import type { IconSlot } from "../shared/ui/icons";',
      "const a = <SlotIcon slot={ICON_SLOT.MODAL_CLOSE} />;",
      'const b = <SlotIcon slot="modal.close" />;',
      "const c = <SlotIcon size={12} slot={'modal.close'} />;",
    ].join("\n"),
    "src/a/File.tsx",
  );
  assert.deepEqual(usage.refs, [{ key: "MODAL_CLOSE", line: 3 }]);
  assert.deepEqual(usage.literals, [4, 5]);
  assert.deepEqual(
    usage.iconImports.map((i) => i.name),
    ["ICON_SLOT", "SlotIcon", "X"],
  );
});

test("图标位全部挂上、没有绕开时不报", () => {
  const problems = evaluateIconSlots({ slotsText: SLOTS_TEXT, files: [MOUNT_BOTH], allow: [] });
  assert.deepEqual(problems, []);
});

test("登记了没挂载 → icon-slot-unmounted；引用了没登记的 → icon-slot-unknown", () => {
  const files = [
    {
      file: "src/a/One.tsx",
      text: "const a = <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />;\nICON_SLOT.NAV_GHOST;",
    },
  ];
  const problems = evaluateIconSlots({ slotsText: SLOTS_TEXT, files, allow: [] });
  assert.deepEqual(rules(problems), [RULE.SLOT_UNKNOWN, RULE.SLOT_UNMOUNTED].sort());
  assert.match(problems.find((p) => p.rule === RULE.SLOT_UNMOUNTED).message, /modal\.close/);
});

test("测试文件和 icons 目录里的引用不算挂载点", () => {
  const onlyInTests = [
    { file: "src/a/Mounts.test.tsx", text: MOUNT_BOTH.text },
    { file: "src/shared/ui/icons/SlotIcon.tsx", text: MOUNT_BOTH.text },
  ];
  const problems = evaluateIconSlots({ slotsText: SLOTS_TEXT, files: onlyInTests, allow: [] });
  assert.deepEqual(rules(problems), [RULE.SLOT_UNMOUNTED, RULE.SLOT_UNMOUNTED]);
});

test("字面量 slot → icon-slot-literal", () => {
  const files = [
    MOUNT_BOTH,
    { file: "src/a/Lit.tsx", text: 'const a = <SlotIcon slot="modal.close" />;' },
  ];
  const problems = evaluateIconSlots({ slotsText: SLOTS_TEXT, files, allow: [] });
  assert.deepEqual(rules(problems), [RULE.SLOT_LITERAL]);
});

test("挂了图标位又直接导入它的默认图标 → icon-slot-bypass；别的文件导入同名图标不算", () => {
  const bypass = {
    file: "src/a/Bypass.tsx",
    text: [
      'import { ICON_SLOT, SlotIcon, X } from "../shared/ui/icons";',
      "const a = <SlotIcon slot={ICON_SLOT.MODAL_CLOSE} />;",
      "const b = <X />;",
    ].join("\n"),
  };
  const elsewhere = { file: "src/a/Other.tsx", text: 'import { X } from "../shared/ui/icons";' };
  const problems = evaluateIconSlots({
    slotsText: SLOTS_TEXT,
    files: [MOUNT_BOTH, bypass, elsewhere],
    allow: [],
  });
  const found = problems.map((p) => [p.rule, p.file, p.line]);
  assert.deepEqual(found, [[RULE.SLOT_BYPASS, "src/a/Bypass.tsx", 1]]);
});

test("豁免表：带理由的豁免放行；用不上或没写理由 → icon-slot-allow-stale", () => {
  const bypass = {
    file: "src/a/Bypass.tsx",
    text: [
      'import { ICON_SLOT, SlotIcon, X } from "../shared/ui/icons";',
      "const a = <SlotIcon slot={ICON_SLOT.MODAL_CLOSE} />;",
    ].join("\n"),
  };
  const used = { file: bypass.file, icon: "X", reason: "菜单里的删除动作" };
  const exempted = evaluateIconSlots({
    slotsText: SLOTS_TEXT,
    files: [MOUNT_BOTH, bypass],
    allow: [used],
  });
  assert.deepEqual(exempted, []);
  const stale = { file: "src/a/Gone.tsx", icon: "X", reason: "早删了" };
  const blank = { file: bypass.file, icon: "X", reason: " " };
  const problems = evaluateIconSlots({
    slotsText: SLOTS_TEXT,
    files: [MOUNT_BOTH],
    allow: [stale, blank],
  });
  assert.deepEqual(rules(problems), [RULE.SLOT_ALLOW_STALE, RULE.SLOT_ALLOW_STALE]);
});

test("找不到 ICON_SLOT 表时直接抛错，不静默放行", () => {
  assert.throws(() => parseIconSlots("export const OTHER = {};"), /ICON_SLOT/);
});

test("真实 iconSlots.ts：68 个位、id 不重复、默认图标都在登记表里", () => {
  const slots = parseIconSlots(fs.readFileSync(path.join(ROOT, ICON_SLOTS_FILE), "utf-8"));
  assert.equal(slots.length, EXPECTED_SLOT_COUNT);
  assert.equal(new Set(slots.map((s) => s.id)).size, slots.length);
  const registered = readRegisteredNames();
  for (const slot of slots) assert.ok(registered.has(slot.icon), `${slot.key} → ${slot.icon}`);
});

test("真实豁免表每条都写了理由", () => {
  for (const entry of ICON_SLOT_BYPASS_ALLOW) assert.ok(entry.reason.trim().length > 0);
});
