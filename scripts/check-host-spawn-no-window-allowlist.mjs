// 子进程隐藏窗口检查的白名单：只放用户本来就要看到窗口的启动点（终端面板 ConPTY、用户主动在外部
// 应用 / 终端里打开、退出安装更新包这类分离进程）。条目在 `scripts/host-spawn-no-window-allowlist.json`：
//   { lang, file, function?, match, scope?, reason }
//   - lang：rust / python / node；file：仓库相对路径（`/` 分隔）；
//   - match：调用点所在行必须含有的片段（不用行号，行号一动名单就悄悄指向别处）；
//   - function：可选，调用点所在函数名，登记了就必须还能在该文件里找到定义；
//   - scope：site（默认，只放行含 match 的那一行）或 file（整份文件不查，用于必须分离的启动点）；
//   - reason：为什么这里必须让用户看到窗口，不得为空。
// 校验：字段缺失 / 理由为空 / 重复登记报 allowlist-invalid；文件已不在扫描范围、找不到含 match 的
// 调用点、登记的函数已不存在都报 exemption-stale，避免过期条目替别的调用点放行。
import fs from "node:fs";
import path from "node:path";

import { LANG, POSIX_SEP, RULE, toPosix } from "./check-host-spawn-no-window-shared.mjs";

export const ALLOWLIST_FILE = "scripts/host-spawn-no-window-allowlist.json";
export const SCOPE = Object.freeze({ SITE: "site", FILE: "file" });

const LANGS = new Set(Object.values(LANG));
const SCOPES = new Set(Object.values(SCOPE));
const REQUIRED_TEXT_FIELDS = Object.freeze(["file", "match", "reason"]);
const ENTRY_KEY_SEP = "\u0000";

const isText = (value) => typeof value === "string" && value.trim().length > 0;
const invalid = (where, text) => ({ file: where, line: 0, rule: RULE.ALLOWLIST_INVALID, text });

function entryIssues(item) {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return ["entry must be an object"];
  }
  const issues = [];
  if (!LANGS.has(item.lang)) issues.push(`lang must be one of ${[...LANGS].join("/")}`);
  for (const field of REQUIRED_TEXT_FIELDS) {
    if (!isText(item[field])) issues.push(`${field} must be a non-empty string`);
  }
  if (item.function !== undefined && !isText(item.function)) {
    issues.push("function must be a non-empty string when given");
  }
  if (item.scope !== undefined && !SCOPES.has(item.scope)) {
    issues.push(`scope must be one of ${[...SCOPES].join("/")}`);
  }
  return issues;
}

/** 校验原始 JSON：返回 `{ entries, problems }`，problems 是 allowlist-invalid 违规。 */
export function parseAllowlist(raw, source = ALLOWLIST_FILE) {
  const entries = [];
  const problems = [];
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.entries)) {
    return { entries, problems: [invalid(source, "top level must be { entries: [...] }")] };
  }
  const seen = new Set();
  raw.entries.forEach((item, index) => {
    const where = `${source}#${index}`;
    const issues = entryIssues(item);
    if (issues.length > 0) {
      problems.push(...issues.map((text) => invalid(where, text)));
      return;
    }
    const entry = Object.freeze({
      lang: item.lang,
      file: toPosix(item.file.trim()),
      function: item.function?.trim() ?? null,
      match: item.match,
      scope: item.scope ?? SCOPE.SITE,
      reason: item.reason.trim(),
    });
    const key = [entry.lang, entry.file, entry.match].join(ENTRY_KEY_SEP);
    if (seen.has(key)) {
      problems.push(invalid(where, `duplicate entry ${entry.file} ${entry.match}`));
      return;
    }
    seen.add(key);
    entries.push(entry);
  });
  return { entries, problems };
}

/** 读 `root` 下的白名单；读不到或不是合法 JSON 时作为 allowlist-invalid 报出，不静默放空。 */
export function loadAllowlist(root) {
  const file = path.join(root, ...ALLOWLIST_FILE.split(POSIX_SEP));
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { entries: [], problems: [invalid(ALLOWLIST_FILE, `unreadable: ${reason}`)] };
  }
  return parseAllowlist(raw);
}

export const entriesFor = (allowlist, lang, file) =>
  allowlist.filter((entry) => entry.lang === lang && entry.file === file);

export const isFileExempt = (entries) => entries.some((entry) => entry.scope === SCOPE.FILE);

/** 调用点所在行（原文）是否被本文件的某条 site 条目放行。 */
export const isSiteExempt = (entries, lineText) =>
  entries.some((entry) => entry.scope === SCOPE.SITE && lineText.includes(entry.match));

const stale = (entry, text) => ({
  file: entry.file,
  line: 0,
  rule: RULE.EXEMPTION_STALE,
  text: `${entry.match} (${text})`,
});

/**
 * 过期条目。`scanned`：Map(file → { lang, code, siteTexts })，siteTexts 是该文件每个候选调用点
 * 所在的原文行；`provided`：调用方给了源码的文件集合，为 null 时要求每条都能在 scanned 里找到
 * （仓库级检查），否则只查给了源码的文件（纯函数单测按需只给部分文件）。
 * `definesFunction`：{ [lang]: (code, name) => boolean }。
 */
export function staleAllowlistEntries(allowlist, scanned, provided, definesFunction) {
  const out = [];
  for (const entry of allowlist) {
    const info = scanned.get(entry.file);
    if (info === undefined) {
      if (provided === null || provided.has(entry.file)) out.push(stale(entry, "file not scanned"));
      continue;
    }
    if (info.lang !== entry.lang) {
      out.push(stale(entry, `file is ${info.lang}, entry says ${entry.lang}`));
    } else if (!info.siteTexts.some((text) => text.includes(entry.match))) {
      out.push(stale(entry, "no spawn site contains match"));
    } else if (entry.function !== null && !definesFunction[entry.lang](info.code, entry.function)) {
      out.push(stale(entry, `function ${entry.function} not found`));
    }
  }
  return out;
}
