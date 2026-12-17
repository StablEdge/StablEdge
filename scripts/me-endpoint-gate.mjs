/**
 * Me 导出树地址白名单门禁（用户 12-17 22:09「必要的 api 还是要留」）。规则写在 export/me-endpoints.json：
 *   ① 自家域名下的主机必须在白名单里（testOnly 的只许在测试文件里）；
 *   ② blockedPaths 在非测试文件里出现就拦（团队版后端接口）；
 *   ③ required 的主机在非测试文件里必须还在，防止把必要接口剥掉；
 *   ④ 白名单里 privacy 的主机必须写进 PRIVACY.md，PRIVACY.md 地址表里的主机也必须在白名单里。
 * 返回命中列表，空表示通过。
 */
import fs from "node:fs";
import path from "node:path";

import { isTestFile } from "./me-secret-scan.mjs";

const MAX_BYTES = 8 * 1024 * 1024;
const URL_RE = /\b(?:https?|wss?):\/\/([A-Za-z0-9.-]+)/gi;
/** PRIVACY.md 表格第一列里用反引号写的主机（可带路径）。 */
const PRIVACY_HOST_RE = /`([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\/[^`]*)?`/gi;

export function loadEndpoints(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "export", "me-endpoints.json"), "utf8"));
}

function isOwn(host, cfg) {
  return cfg.ownDomains.some((d) => host === d || host.endsWith(`.${d}`));
}

function isReserved(host, cfg) {
  return cfg.reservedSuffixes.some((s) => host.endsWith(s));
}

/** 扫一个文件：返回 {hosts: Set, hits: []}。 */
export function scanEndpoints(rel, text, cfg) {
  const byHost = new Map(cfg.hosts.map((h) => [h.host, h]));
  const test = isTestFile(rel);
  const hosts = new Set();
  const hits = [];
  for (const m of text.matchAll(URL_RE)) {
    const host = m[1].toLowerCase().replace(/\.+$/, "");
    hosts.add(host);
    if (!isOwn(host, cfg) || isReserved(host, cfg)) continue;
    const entry = byHost.get(host);
    const line = text.slice(0, m.index).split("\n").length;
    if (!entry) hits.push({ file: rel, line, rule: "own-host-not-allowed", host });
    else if (entry.testOnly && !test) hits.push({ file: rel, line, rule: "test-only-host", host });
  }
  // 团队版后端接口路径测试文件里也拦：公开仓库里不留（维护者 12-17 22:3x）。
  for (const b of cfg.blockedPaths) {
    const re = new RegExp(b.re, "gi");
    for (const m of text.matchAll(re))
      hits.push({
        file: rel,
        line: text.slice(0, m.index).split("\n").length,
        rule: "blocked-path",
        host: m[0],
      });
  }
  return { hosts, hits, test };
}

export function endpointHits(root, files, cfg) {
  const hits = [];
  const seenNonTest = new Set();
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).size > MAX_BYTES) continue;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) continue;
    const r = scanEndpoints(rel, buf.toString("utf8"), cfg);
    hits.push(...r.hits);
    if (!r.test) for (const h of r.hosts) seenNonTest.add(h);
  }
  for (const h of cfg.hosts)
    if (h.required && !seenNonTest.has(h.host))
      hits.push({ file: "", line: 0, rule: "required-host-missing", host: h.host });

  const privacyPath = path.join(root, "PRIVACY.md");
  if (!fs.existsSync(privacyPath)) {
    hits.push({ file: "PRIVACY.md", line: 0, rule: "privacy-missing", host: "" });
    return hits;
  }
  const privacy = fs.readFileSync(privacyPath, "utf8");
  // 只看表格第一列（地址列）；后面几列里的 `latest.json` 这类是文件名。
  const firstCells = privacy
    .split("\n")
    .filter((l) => l.trimStart().startsWith("|"))
    .map((l) => l.trim().split("|")[1] ?? "");
  const listed = new Set(
    firstCells.flatMap((c) => [...c.matchAll(PRIVACY_HOST_RE)].map((m) => m[1].toLowerCase())),
  );
  const allowed = new Set(cfg.hosts.map((h) => h.host));
  for (const h of cfg.hosts)
    if (h.privacy && !listed.has(h.host))
      hits.push({ file: "PRIVACY.md", line: 0, rule: "privacy-row-missing", host: h.host });
  for (const host of listed)
    if (!allowed.has(host))
      hits.push({ file: "PRIVACY.md", line: 0, rule: "privacy-host-not-in-allowlist", host });
  return hits;
}
