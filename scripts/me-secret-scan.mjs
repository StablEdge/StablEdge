/**
 * 导出树密钥扫描（用户 12-17 22:06「清理所有 token 和密钥」）：导出树里命中任何一条都不许导出。
 * 公开仓库另由 GitHub 管理用 gitleaks / trufflehog 复扫；这里是导出当场的第一道。
 *
 * 只认「像真值」的字面量：
 *   - 私钥头后面要跟着真正的密钥正文（≥64 个 base64 字符）；只有头、正文是 abc 的测试串不算。
 *   - token 形状的值带明显造假序列（ABCDEFGH、123456、EXAMPLE、test、xxx…）的不算。
 *   - password/secret/token = "字面值"：占位符（${…}、<…>、***、REDACTED、环境变量引用等）不算，测试里的不算。
 *   - 私网地址：测试里（测试文件、Rust 的 #[cfg(test)] 之后）不算。
 * 确实要留在源码里的写进 ALLOW，精确到文件和规则并写理由；不许整目录豁免。
 */
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 8 * 1024 * 1024;

/** kind：token = 形状即密钥；literal = 键值字面量；ip = 私网地址；pem = 私钥正文。 */
export const SECRET_RULES = Object.freeze([
  {
    name: "private-key",
    kind: "pem",
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\\r|\\n|\s)+([A-Za-z0-9+/=]{64,})/g,
  },
  {
    name: "openai-like-sk",
    kind: "token",
    re: /(?<![A-Za-z0-9_-])sk-(?:proj-|ant-|or-)?[A-Za-z0-9_-]{32,}/g,
  },
  {
    name: "github-token",
    kind: "token",
    re: /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g,
  },
  { name: "gitlab-token", kind: "token", re: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g },
  { name: "aws-key-id", kind: "token", re: /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g },
  {
    name: "aliyun-key-id",
    kind: "token",
    re: /(?<![A-Za-z0-9])LTAI[0-9A-Za-z]{12,24}(?![0-9A-Za-z])/g,
  },
  { name: "slack-token", kind: "token", re: /(?<![A-Za-z0-9])xox[abposr]-[0-9A-Za-z-]{10,}/g },
  { name: "bearer-literal", kind: "token", re: /Bearer\s+[A-Za-z0-9._~+/-]{32,}=*/g },
  {
    name: "credential-literal",
    kind: "literal",
    re: /(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|private[_-]?key)["']?\s*[:=]\s*["']([^"'\s]{8,})["']/gi,
  },
  {
    name: "private-ip",
    kind: "ip",
    re: /(?<![0-9.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?![0-9./])/g,
  },
]);

/** token 形状里的造假序列。 */
const FAKE_TOKEN =
  /abcdefgh|ABCDEFGH|0123456|123456|EXAMPLE|test|fake|dummy|token|x{4,}|X{4,}|0{8,}/i;

/** 键值字面量的占位值。 */
const PLACEHOLDER =
  /\$\{|\{\{|<[^>]*>|x{3,}|\*{3,}|\.{3}|example|placeholder|dummy|fake|redacted|your[-_]|changeme|sample|mock|process\.env|os\.environ|getenv/i;

/** 文件名层面：导出树里一律不能有的东西。 */
export function forbiddenFileRule(rel) {
  const base = rel.split("/").pop();
  if (/^\.env(?:\.(?!example$|sample$|template$)[^/]+)?$/.test(base)) return "env-file";
  if (base === "dev.json") return "dev-json";
  if (/\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(base)) return "key-file";
  if (/^(?:id_rsa|id_ed25519|id_ecdsa)$/.test(base)) return "ssh-key-file";
  return null;
}

/**
 * 允许清单：[文件, 规则, 理由]。文件是导出树相对路径（正斜杠），精确到文件。
 * @type {ReadonlyArray<readonly [string, string, string]>}
 */
export const ALLOW = Object.freeze([
  [
    "src-tauri/src/mobile/net.rs",
    "private-ip",
    "UDP 探路目标（不发包，只取出口网卡），不是部署地址",
  ],
  [
    "plugin/com.stabledge.fun-asr/payload/i18n/en-US.json",
    "private-ip",
    "服务地址输入框的占位示例",
  ],
  [
    "plugin/com.stabledge.fun-asr/payload/i18n/zh-CN.json",
    "private-ip",
    "服务地址输入框的占位示例",
  ],
  ["plugin/com.stabledge.fun-asr/payload/ui/index.html", "private-ip", "服务地址输入框的占位示例"],
  [
    "plugin/com.stabledge.index-tts/payload/i18n/en-US.json",
    "private-ip",
    "服务地址输入框的占位示例",
  ],
  [
    "plugin/com.stabledge.index-tts/payload/i18n/zh-CN.json",
    "private-ip",
    "服务地址输入框的占位示例",
  ],
  [
    "plugin/com.stabledge.index-tts/payload/ui/index.html",
    "private-ip",
    "服务地址输入框的占位示例",
  ],
  [
    "python/app/share_redaction_vectors.json",
    "bearer-literal",
    "脱敏规则的测试向量，JWT 三段是「header/sub/signature」的 base64 假值",
  ],
]);

/** 键值字面量的值像不像真凭据：标签文案、常量名、占位符都不算；要同时有字母和数字。 */
function looksLikeSecretValue(value) {
  if (PLACEHOLDER.test(value)) return false;
  if (/^[A-Z0-9_.:-]+$/.test(value)) return false;
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

function allowed(rel, rule, allow) {
  return allow.some(([f, r]) => f === rel && r === rule);
}

export function isTestFile(rel) {
  return (
    /(?:^|\/)(?:tests?|__tests__|fixtures?)\//.test(rel) ||
    /[._-](?:test|spec|tests)\.[^/]+$/.test(rel) ||
    /(?:^|\/)(?:test_[^/]+|conftest)\.py$/.test(rel) ||
    /(?:^|\/)tests?(?:_[^/]+)?\.rs$/.test(rel) ||
    /_vectors\.json$/.test(rel)
  );
}

/** Rust 文件里 #[cfg(test)] 起算的位置（之后都算测试）；其他文件 Infinity。 */
function testStart(rel, text) {
  if (!rel.endsWith(".rs")) return Infinity;
  const i = text.indexOf("#[cfg(test)]");
  return i < 0 ? Infinity : i;
}

/** 扫一个文件的文本，返回命中 {file, rule, line, sample}。 */
export function scanText(rel, text, allow = ALLOW) {
  const hits = [];
  const testFile = isTestFile(rel);
  const testFrom = testStart(rel, text);
  for (const rule of SECRET_RULES) {
    if (allowed(rel, rule.name, allow)) continue;
    for (const m of text.matchAll(rule.re)) {
      const inTest = testFile || m.index >= testFrom;
      const value = m[1] ?? m[0];
      if (rule.kind === "token" && FAKE_TOKEN.test(value)) continue;
      if (rule.kind === "literal" && (inTest || !looksLikeSecretValue(value))) continue;
      if (rule.kind === "ip" && inTest) continue;
      const line = text.slice(0, m.index).split("\n").length;
      hits.push({ file: rel, rule: rule.name, line, sample: `${m[0].slice(0, 10)}…` });
    }
  }
  return hits;
}

/** 扫导出树：files 是相对路径（正斜杠）。返回命中列表，空表示干净。 */
export function secretHits(root, files, allow = ALLOW) {
  const hits = [];
  for (const rel of files) {
    const fileRule = forbiddenFileRule(rel);
    if (fileRule && !allowed(rel, fileRule, allow))
      hits.push({ file: rel, rule: fileRule, line: 0, sample: "" });
    const abs = path.join(root, rel);
    if (fs.statSync(abs).size > MAX_BYTES) continue;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) continue;
    hits.push(...scanText(rel, buf.toString("utf8"), allow));
  }
  return hits;
}
