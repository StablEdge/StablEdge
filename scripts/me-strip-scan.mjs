/**
 * StablEdge Me 剥离扫描的纯函数部分（D12）：解析 `export/me-strip.list`，找出登记点之外对被剥路径的引用。
 * CLI 见 `check-me-strip.mjs`；`check-me-flavor.mjs` 的静态检查也调 {@link meStripFailures}。
 *
 * 认的引用：TS/TSX 的 import / export from / 动态 import / vi.mock（相对路径与 `@/`）；Rust 的 `crate::`、
 * `super::` 路径与 `mod x;` 声明（宿主 `src-tauri/src` 与终端客户端 `tui/src` 两个 crate，`crate::` 各按各的根）；Python 的 `from … import` / `import …`（绝对与相对）与 `import_module("…")`。
 */
import fs from "node:fs";
import path from "node:path";

export const STRIP_LIST = "export/me-strip.list";
export const STRIP_BASELINE = "export/me-strip.baseline.json";
export const SCAN_ROOTS = ["src", "src-tauri/src", "tui/src", "python/app"];
const SKIP_DIRS = new Set(["node_modules", "__pycache__", ".venv", "generated", "dist", "target"]);
const SOURCE_EXT = new Set([".ts", ".tsx", ".rs", ".py"]);
const SECTIONS = new Set(["strip", "replace", "registry", "symbols"]);
const TS_ALIAS = "@/";

/** 解析清单：`[section]` 分段，`#` 注释。 */
export function parseStripList(text) {
  const out = { strip: [], replace: [], registry: new Set(), symbols: [], errors: [] };
  let section = null;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return;
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) {
      section = SECTIONS.has(header[1]) ? header[1] : null;
      if (!section) out.errors.push(`第 ${index + 1} 行：未知分段 ${line}`);
      return;
    }
    if (section === "strip") out.strip.push(stripEntry(line));
    else if (section === "replace") {
      const [to, from] = line.split("<=").map((s) => s.trim());
      if (to && from) out.replace.push({ to, from });
      else out.errors.push(`第 ${index + 1} 行：replace 写法应为 \`目标 <= 来源\``);
    } else if (section === "registry") out.registry.add(line);
    else if (section === "symbols") out.symbols.push(line);
    else out.errors.push(`第 ${index + 1} 行：不在任何分段里`);
  });
  return out;
}

function stripEntry(line) {
  if (line.endsWith("/")) return { path: line, kind: "dir" };
  if (line.includes("*")) {
    const dir = path.posix.dirname(line);
    const escaped = path.posix
      .basename(line)
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace("*", ".*");
    return { path: line, kind: "glob", dir, re: new RegExp(`^${escaped}$`) };
  }
  return { path: line, kind: "file" };
}

/**
 * 同目录的测试文件跟着被测模块走：`x.test.ts(x)` → `x.ts(x)`，`test_x.py` → `x.py`，`x_tests.rs` → `x.rs`。
 * 导出时它们和被测模块一起删，不算登记点之外的残留引用。
 */
function testSubject(rel) {
  const dir = path.posix.dirname(rel);
  const name = path.posix.basename(rel);
  const ts = /^(.+)\.test\.tsx?$/.exec(name);
  if (ts) return [`${dir}/${ts[1]}.ts`, `${dir}/${ts[1]}.tsx`];
  const py = /^test_(.+\.py)$/.exec(name);
  if (py) return [`${dir}/${py[1]}`];
  const rs = /^(.+)_tests\.rs$/.exec(name);
  if (rs) return [`${dir}/${rs[1]}.rs`];
  return [];
}

function entryHit(rel, e) {
  if (e.kind === "dir") return (rel + "/").startsWith(e.path);
  if (e.kind === "file") return rel === e.path;
  return path.posix.dirname(rel) === e.dir && e.re.test(path.posix.basename(rel));
}

/** `rel`（仓库根相对、用 /）是否落在某条剥离项里；返回那一条的 path。 */
export function stripHit(rel, entries) {
  for (const e of entries) if (entryHit(rel, e)) return e.path;
  return null;
}

/** 扫描时跳过的文件：本身被剥，或是被剥模块的同目录测试。 */
export function isStripped(rel, entries) {
  return Boolean(stripHit(rel, entries) || testSubject(rel).some((s) => stripHit(s, entries)));
}

const TS_RES = [
  /(?:import|export)\s[^;'"]*?from\s*["']([^"']+)["']/g,
  /import\s*\(\s*["']([^"']+)["']\s*\)/g,
  /^\s*import\s+["']([^"']+)["']/gm,
  /vi\.mock\(\s*["']([^"']+)["']/g,
];

function tsRefs(rel, text) {
  const dir = path.posix.dirname(rel);
  const out = [];
  for (const re of TS_RES) {
    for (const m of text.matchAll(re)) {
      const spec = m[1];
      let base = null;
      if (spec.startsWith(".")) base = path.posix.normalize(path.posix.join(dir, spec));
      else if (spec.startsWith(TS_ALIAS)) base = `src/${spec.slice(TS_ALIAS.length)}`;
      if (base)
        out.push([base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]);
    }
  }
  return out;
}

/** 各 crate 的源码根：不在终端客户端里的都按宿主算。 */
const TUI_RUST_ROOT = "tui/src";
const HOST_RUST_ROOT = "src-tauri/src";

function rustRoot(rel) {
  return rel.startsWith(`${TUI_RUST_ROOT}/`) ? TUI_RUST_ROOT : HOST_RUST_ROOT;
}

/** Rust 文件对应的模块段（`a/b.rs` → [a,b]，`a/mod.rs` → [a]，`lib.rs` → []）及其子模块所在目录。 */
function rustModule(rel) {
  const inner = rel
    .slice(rustRoot(rel).length + 1)
    .replace(/\.rs$/, "")
    .split("/");
  const last = inner[inner.length - 1];
  if (last === "mod" || (inner.length === 1 && (last === "lib" || last === "main"))) inner.pop();
  const isDirModule = rel.endsWith("/mod.rs") || /\/(lib|main)\.rs$/.test(rel);
  const childDir = isDirModule ? path.posix.dirname(rel) : rel.replace(/\.rs$/, "");
  return { segs: inner, childDir };
}

function rustCandidates(root, segs) {
  const out = [];
  for (let k = 1; k <= segs.length; k += 1) {
    const base = `${root}/${segs.slice(0, k).join("/")}`;
    out.push(`${base}.rs`, `${base}/mod.rs`);
  }
  return out;
}

function rsRefs(rel, text) {
  const root = rustRoot(rel);
  const { segs, childDir } = rustModule(rel);
  const code = text.replace(/\/\/[^\n]*/g, "");
  const out = [];
  for (const m of code.matchAll(/\bcrate((?:::[A-Za-z_][A-Za-z0-9_]*)+)/g))
    out.push(rustCandidates(root, m[1].slice(2).split("::")));
  for (const m of code.matchAll(/\bsuper((?:::[A-Za-z_][A-Za-z0-9_]*)+)/g))
    out.push(rustCandidates(root, [...segs.slice(0, -1), ...m[1].slice(2).split("::")]));
  for (const m of code.matchAll(/\bself((?:::[A-Za-z_][A-Za-z0-9_]*)+)/g))
    out.push(rustCandidates(root, [...segs, ...m[1].slice(2).split("::")]));
  for (const m of code.matchAll(
    /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gm,
  ))
    out.push([`${childDir}/${m[1]}.rs`, `${childDir}/${m[1]}/mod.rs`]);
  return out;
}

const PY_ROOT = "python";

function pyCandidates(dotted) {
  const segs = dotted.split(".").filter(Boolean);
  const out = [];
  for (let k = 1; k <= segs.length; k += 1) {
    const base = `${PY_ROOT}/${segs.slice(0, k).join("/")}`;
    out.push(`${base}.py`, `${base}/__init__.py`);
  }
  return out;
}

function pyRefs(rel, text) {
  const pkg = path.posix
    .dirname(rel)
    .slice(PY_ROOT.length + 1)
    .split("/");
  const out = [];
  const absolute = (mod) => {
    const dots = /^\.+/.exec(mod)?.[0].length ?? 0;
    if (!dots) return mod;
    const base = pkg.slice(0, pkg.length - (dots - 1));
    return [...base, mod.slice(dots)].filter(Boolean).join(".");
  };
  for (const m of text.matchAll(/^\s*from\s+([.\w]+)\s+import\s+\(?([^)\n]+)/gm)) {
    const mod = absolute(m[1]);
    out.push(pyCandidates(mod));
    for (const name of m[2].split(",")) {
      const n = name.trim().split(/\s+/)[0];
      if (/^\w+$/.test(n)) out.push(pyCandidates(`${mod}.${n}`).slice(-2));
    }
  }
  for (const m of text.matchAll(/^\s*import\s+([\w.]+)/gm)) out.push(pyCandidates(m[1]));
  for (const m of text.matchAll(/import_module\(\s*["']([\w.]+)["']/g))
    out.push(pyCandidates(m[1]));
  return out;
}

const REF_FINDERS = { ".ts": tsRefs, ".tsx": tsRefs, ".rs": rsRefs, ".py": pyRefs };

/** 一个文件里对被剥路径的引用：`{ target: 剥离项 path, count }[]`。 */
export function fileStripRefs(rel, text, entries) {
  const counts = new Map();
  for (const candidates of REF_FINDERS[path.posix.extname(rel)](rel, text)) {
    const hit = candidates.map((c) => stripHit(c, entries)).find(Boolean);
    if (hit) counts.set(hit, (counts.get(hit) ?? 0) + 1);
  }
  return [...counts].map(([target, count]) => ({ target, count }));
}

function walk(root, dir, out) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, rel, out);
    } else if (SOURCE_EXT.has(path.extname(entry.name))) out.push(rel);
  }
  return out;
}

/** 扫描整个仓库：登记点与被剥路径自身之外，每个文件引用被剥路径的次数。 */
export function scanStripRefs(root, list) {
  const files = {};
  const byTarget = {};
  for (const scanRoot of SCAN_ROOTS) {
    if (!fs.existsSync(path.join(root, scanRoot))) continue;
    for (const rel of walk(root, scanRoot, [])) {
      if (list.registry.has(rel) || isStripped(rel, list.strip)) continue;
      const refs = fileStripRefs(rel, fs.readFileSync(path.join(root, rel), "utf8"), list.strip);
      if (!refs.length) continue;
      files[rel] = refs.reduce((sum, r) => sum + r.count, 0);
      for (const r of refs) byTarget[r.target] = (byTarget[r.target] ?? 0) + r.count;
    }
  }
  return { files, byTarget };
}

/** 与基线比：新增文件或次数变多算失败；变少的列出来提示下调。 */
export function compareBaseline(current, baseline) {
  const increased = [];
  const decreased = [];
  for (const [file, count] of Object.entries(current)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) increased.push({ file, count, allowed });
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const count = current[file] ?? 0;
    if (count < allowed) decreased.push({ file, count, allowed });
  }
  return { increased, decreased };
}

export function readBaseline(root) {
  const file = path.join(root, STRIP_BASELINE);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")).files ?? {}) : null;
}

const VITE_CONFIG = "vite.config.ts";

/** src/flavor 下的 [replace] 项必须在 vite.config.ts 的 ME_TEAM_TABLES 里，me 档构建才会换成空实现。 */
export function viteAliasFailures(root, list) {
  const vite = fs.readFileSync(path.join(root, VITE_CONFIG), "utf8");
  const tables = /ME_TEAM_TABLES\s*=\s*\[([^\]]*)\]/.exec(vite)?.[1] ?? "";
  return list.replace
    .filter((r) => r.to.startsWith("src/flavor/"))
    .map((r) => path.posix.basename(r.to).replace(/\.tsx?$/, ""))
    .filter((name) => !tables.includes(`"${name}"`))
    .map((name) => `${VITE_CONFIG} 的 ME_TEAM_TABLES 缺少 ${name}（me 档构建不会换成 .me 空实现）`);
}

/**
 * 是不是 export-me 导出后的树（公开仓、导出目录）：[replace] 的来源都已换进目标、来源文件都不在了。
 * 内部仓库里来源和目标都在（{@link meStripFailures} 要求），两种都不像时按内部仓库查，照样报缺文件。
 */
export function isExportedTree(root) {
  const list = parseStripList(fs.readFileSync(path.join(root, STRIP_LIST), "utf8"));
  const has = (p) => fs.existsSync(path.join(root, p));
  return list.replace.length > 0 && list.replace.every((r) => has(r.to) && !has(r.from));
}

/** 给 check-me-flavor.mjs 用：清单有错、基线缺失、登记点之外的引用变多时各返回一条失败。导出树里 [replace] 只查目标。 */
export function meStripFailures(root, { exported = false } = {}) {
  const list = parseStripList(fs.readFileSync(path.join(root, STRIP_LIST), "utf8"));
  const failures = list.errors.map((e) => `${STRIP_LIST} ${e}`);
  for (const r of list.replace)
    for (const p of exported ? [r.to] : [r.to, r.from])
      if (!fs.existsSync(path.join(root, p)))
        failures.push(`${STRIP_LIST} [replace] 文件不存在：${p}`);
  failures.push(...viteAliasFailures(root, list));
  const baseline = readBaseline(root);
  if (!baseline)
    return [
      ...failures,
      `缺少 ${STRIP_BASELINE}（node scripts/check-me-strip.mjs --init 生成一次）`,
    ];
  const { increased } = compareBaseline(scanStripRefs(root, list).files, baseline);
  for (const { file, count, allowed } of increased)
    failures.push(
      `${file} 在登记点之外引用被剥模块 ${count} 处（基线 ${allowed}）：改成经 src/flavor/teamModules、` +
        `command_registry 逐条 cfg 或 python/app/api/team_routes 引用`,
    );
  return failures;
}
