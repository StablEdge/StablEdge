/**
 * 主题图标门禁（方案 2.10 / 3.3），纯函数，由 check-structure.ts 的 checkThemeIcons 读文件后调用：
 *
 *   lucide-icons-only   src/shared/ui/icons/ 以外（含测试、动态 import、vi.mock / importActual）
 *                       不得出现 "lucide-react" 模块名；图标一律从包装层导入，主题才换得掉。
 *   icon-slot-unknown   引用了 iconSlots.ts 没登记的 ICON_SLOT.X。
 *   icon-slot-unmounted iconSlots.ts 登记了、但 src（测试与 icons 目录以外）没有任何挂载点。
 *   icon-slot-literal   <SlotIcon slot="..."> 写字面量，绕开 ICON_SLOT 表、门禁对不上账。
 *   icon-slot-bypass    挂了某图标位的文件，又从 icons 直接导入该位的默认图标——同一个位置
 *                       一半走图标位一半走名字，换主题时只换掉一半。确实是别的用途时登记到
 *                       ICON_SLOT_BYPASS_ALLOW 并写明理由；用不上的豁免报 icon-slot-allow-stale。
 */

import path from "node:path";
import { ICONS_DIR, stripComments } from "./theme-icons-migrate.mjs";

export const ICON_SLOTS_FILE = `${ICONS_DIR}/iconSlots.ts`;

export const RULE = {
  LUCIDE_ONLY: "lucide-icons-only",
  SLOT_UNKNOWN: "icon-slot-unknown",
  SLOT_UNMOUNTED: "icon-slot-unmounted",
  SLOT_LITERAL: "icon-slot-literal",
  SLOT_BYPASS: "icon-slot-bypass",
  SLOT_ALLOW_STALE: "icon-slot-allow-stale",
};

/** 挂了图标位、又因别的用途直接用该位默认图标的地方；每条必须写理由。 */
export const ICON_SLOT_BYPASS_ALLOW = [
  {
    file: "src/components/Layout/workspaceSidebar/SidebarFolderGroup.tsx",
    icon: "Pin",
    reason: "右键菜单「置顶分组」的动作图标，不是标题行上的已置顶标记（sidebar.pinned）",
  },
];

const MESSAGE = {
  LUCIDE_ONLY: "禁止直连 lucide-react；图标统一从 src/shared/ui/icons 导入。",
  SLOT_LITERAL: "SlotIcon 的 slot 必须写 ICON_SLOT.X，不写字面量。",
  MISSING_TABLE: `${ICON_SLOTS_FILE} 里找不到 \`export const ICON_SLOT = {…} as const\`。`,
  unknown: (key) => `ICON_SLOT.${key} 没在 ${ICON_SLOTS_FILE} 登记。`,
  unmounted: (slot) => `图标位 ${slot.id}（${slot.key}）没有挂载点。`,
  bypass: (slotId, name) =>
    `本文件挂了图标位 ${slotId}，又直接导入了它的默认图标 ${name}；` +
    "改用 SlotIcon，或在 ICON_SLOT_BYPASS_ALLOW 登记理由。",
  allowNoReason: (icon) => `豁免 ${icon} 没写理由。`,
  allowStale: (icon) => `豁免 ${icon} 已用不上，从 ICON_SLOT_BYPASS_ALLOW 删掉。`,
};

const LUCIDE_LITERAL_RE = /(["'`])lucide-react(?:\/[^"'`\n]*)?\1/g;
const SLOT_TABLE_RE = /export const ICON_SLOT = \{([\s\S]*?)\} as const;/;
const SLOT_ENTRY_RE = /^\s*([A-Z][A-Z0-9_]*):\s*"([^"]+)",?\s*$/gm;
const SLOT_DEFAULT_RE = /\[S\.([A-Z][A-Z0-9_]*)\]:\s*\{\s*icon:\s*"([A-Za-z0-9]+)"/g;
const SLOT_REF_RE = /\bICON_SLOT\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
const SLOT_LITERAL_RE = /<SlotIcon\b[^>]*?\bslot=(?:"|'|\{\s*["'`])/g;
const NAMED_IMPORT_RE = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+(["'])([^"'\n]+)\3/g;

export function lineAt(text, index) {
  return text.slice(0, index).split("\n").length;
}

export function isInsideIconsDir(relPath) {
  return relPath === ICONS_DIR || relPath.startsWith(`${ICONS_DIR}/`);
}

export function isTestPath(relPath) {
  return /\.(?:test|perf)\.tsx?$/.test(relPath);
}

/** 文件里所有 "lucide-react"（及其子路径）模块名所在行；注释里提到不算。 */
export function findLucideReferences(text) {
  const code = stripComments(text);
  return [...code.matchAll(LUCIDE_LITERAL_RE)].map((m) => lineAt(code, m.index));
}

/** 解析 iconSlots.ts：按登记顺序返回 { key, id, icon }。 */
export function parseIconSlots(text) {
  const table = SLOT_TABLE_RE.exec(text);
  if (!table) throw new Error(MESSAGE.MISSING_TABLE);
  const defaults = new Map([...text.matchAll(SLOT_DEFAULT_RE)].map((m) => [m[1], m[2]]));
  return [...table[1].matchAll(SLOT_ENTRY_RE)].map((m) => ({
    key: m[1],
    id: m[2],
    icon: defaults.get(m[1]) ?? null,
  }));
}

/** import 的模块名解析后是不是图标包装层入口（src/shared/ui/icons 或其 index）。 */
export function isIconsModule(fromFile, specifier) {
  if (!specifier.startsWith(".")) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  return resolved === ICONS_DIR || resolved === `${ICONS_DIR}/index`;
}

/** 扫一个源文件：ICON_SLOT.X 引用、SlotIcon 字面量 slot、从 icons 导入的值名字。 */
export function scanSlotUsage(text, fromFile) {
  const code = stripComments(text);
  const refs = [...code.matchAll(SLOT_REF_RE)].map((m) => ({
    key: m[1],
    line: lineAt(code, m.index),
  }));
  const literals = [...code.matchAll(SLOT_LITERAL_RE)].map((m) => lineAt(code, m.index));
  const iconImports = [];
  for (const m of code.matchAll(NAMED_IMPORT_RE)) {
    if (m[1] || !isIconsModule(fromFile, m[4])) continue;
    for (const raw of m[2].split(",")) {
      const spec = raw.trim();
      if (!spec || spec.startsWith("type ")) continue;
      iconImports.push({ name: spec.split(/\s+as\s+/)[0].trim(), line: lineAt(code, m.index) });
    }
  }
  return { refs, literals, iconImports };
}

function problem(rule, file, line, message) {
  return { rule, file, line, message };
}

/** lucide-icons-only：files 为 [{ file, text }]，file 是相对仓库根、正斜杠的路径。 */
export function evaluateLucideImports(files) {
  const out = [];
  for (const { file, text } of files) {
    if (isInsideIconsDir(file)) continue;
    for (const line of findLucideReferences(text)) {
      out.push(problem(RULE.LUCIDE_ONLY, file, line, MESSAGE.LUCIDE_ONLY));
    }
  }
  return out;
}

/**
 * 图标位双向对账。files 只放运行时源文件（不含测试与 icons 目录）；allow 默认取
 * ICON_SLOT_BYPASS_ALLOW，测试可以传自己的表。
 */
export function evaluateIconSlots({ slotsText, files, allow = ICON_SLOT_BYPASS_ALLOW }) {
  const slots = parseIconSlots(slotsText);
  const byKey = new Map(slots.map((s) => [s.key, s]));
  const mounted = new Set();
  const usedAllow = new Set();
  const out = [];
  for (const { file, text } of files) {
    if (isInsideIconsDir(file) || isTestPath(file)) continue;
    const { refs, literals, iconImports } = scanSlotUsage(text, file);
    for (const line of literals) {
      out.push(problem(RULE.SLOT_LITERAL, file, line, MESSAGE.SLOT_LITERAL));
    }
    const fileDefaults = new Map();
    for (const { key, line } of refs) {
      const slot = byKey.get(key);
      if (!slot) {
        out.push(problem(RULE.SLOT_UNKNOWN, file, line, MESSAGE.unknown(key)));
        continue;
      }
      mounted.add(key);
      if (slot.icon && !fileDefaults.has(slot.icon)) fileDefaults.set(slot.icon, slot.id);
    }
    for (const { name, line } of iconImports) {
      const slotId = fileDefaults.get(name);
      if (slotId === undefined) continue;
      const exempt = allow.find((a) => a.file === file && a.icon === name);
      if (exempt) {
        usedAllow.add(exempt);
        continue;
      }
      out.push(problem(RULE.SLOT_BYPASS, file, line, MESSAGE.bypass(slotId, name)));
    }
  }
  for (const slot of slots) {
    if (!mounted.has(slot.key)) {
      out.push(problem(RULE.SLOT_UNMOUNTED, ICON_SLOTS_FILE, 0, MESSAGE.unmounted(slot)));
    }
  }
  for (const a of allow) {
    if (!a.reason || !a.reason.trim()) {
      out.push(problem(RULE.SLOT_ALLOW_STALE, a.file, 0, MESSAGE.allowNoReason(a.icon)));
    } else if (!usedAllow.has(a)) {
      out.push(problem(RULE.SLOT_ALLOW_STALE, a.file, 0, MESSAGE.allowStale(a.icon)));
    }
  }
  return out;
}
