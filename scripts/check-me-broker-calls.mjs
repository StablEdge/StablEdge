/**
 * check-me-flavor 的凭据租约调用点核对（me 分支专有，P-004）。
 *
 * 个人版没有账号登录，凭据 broker 里永远没有会话，`ensure_lease(` 必然得到
 * `CREDENTIAL_NOT_AUTHENTICATED`。所以宿主生产代码里每一个 `ensure_lease(` 调用点都必须登记在下表：
 * - `gate`：个人版也会走到（对话、任务引擎、听写等用模型的路径），文件里必须有这道能力位判断，
 *   不经 DAB 时不去要租约；
 * - `account`：只有团队账号才有的功能，个人版走不到或走到时报「需要团队版账号」（前端 meErrorText）。
 * 新增调用点不登记即失败，登记时必须写清是哪一类、为什么。
 *
 * P-006 补两端（P-004 只扫了 Rust，漏了前端发送前的预检）：
 * - 前端：`ensureHostToken(` / `tryEnsureHostToken(` / `refreshHostSession(` 及对应 CMD 常量的调用点同样登记，
 *   用模型的路径必须判 `BUILD_CAPS.DAB_GATEWAY`；
 * - Python：宿主租约路由 `_ROUTE_CREDENTIAL_LEASE` 只许出现在登记的文件里，且该文件必须先判 `is_me_build()`
 *   （个人版直接给本机租约，不向宿主要）。
 *
 * Me 终端版（对齐稿 v1 §5）：终端客户端 `tui/src` 和 Me 的 npm 启动器目录只是客户端，生产代码里不许出现
 * UB / DAB 的接口路径（`/api/v<数字>/`）和服务器表（`servers.generated`）；要调服务只能经宿主桥。
 */

import fs from "node:fs";
import path from "node:path";

const CALL = /\.ensure_lease\(/;

/** 用模型的路径：文件里必须出现对应的能力位判断。 */
const GATED = {
  "asr_client/client.rs": { gate: "caps::LOCAL_MODEL_CORE", why: "听写：本地核心直接走管道" },
  "commands/agent/credentials.rs": { gate: "caps::DAB_GATEWAY", why: "发消息前的凭据预检" },
  "task_engine/llm_stream.rs": { gate: "caps::DAB_GATEWAY", why: "任务引擎 LLM 节点" },
};

/** 只属于团队账号的功能（个人版前端无入口，或命中时给「需要团队版账号」文案）。 */
const ACCOUNT_ONLY = {
  "billing_client/mod.rs": "UB 计费与额度",
  "commands/credentials.rs": "前端直连 UB / DAB 的 token 命令",
  "commands/file_manager/cloud_drive/session.rs": "云盘",
  "commands/file_manager/cloud_open/fetch.rs": "云端文件打开",
  "commands/skills/helpers.rs": "企业 Skill 后端",
  "enterprise_skills/sync.rs": "企业 Skill 同步",
  "host/headless/net_watch.rs": "UB 连通性探测（团队同步重连）",
  "issues/platform/ext_audit_runner.rs": "同事待办外部审计",
  "issues/sync/runner.rs": "待办云同步",
  "kb_client/credentials.rs": "云知识库",
  "plugin/oauth/relay/env.rs": "插件 OAuth 经我们的中转",
  "security/server/routes/credential_lease.rs":
    "sidecar 访问 DAB 的租约路由；个人版 sidecar 用本机租约不调",
  "sync/push/runtime.rs":
    "团队同步的 SSE 推送（UB）；lifecycle 没有 broker 会话时不建（不是手机随行，手机随行走中转自签）",
  "tui_bridge/account_join.rs": "终端版登录桥（个人版不随包）",
  "tui_bridge/display_name.rs": "终端版登录桥（个人版不随包）",
  "tui_bridge/password_change_host.rs": "终端版登录桥（个人版不随包）",
};

/** 前端：向宿主要登录凭据（经 broker）的调用。 */
const TS_CALL =
  /\b(?:ensureHostToken|tryEnsureHostToken|refreshHostSession)\(|CMD\.CREDENTIAL_(?:TOKEN_ENSURE|SESSION_REFRESH)\b/;
const TS_GATE = "BUILD_CAPS.DAB_GATEWAY";
/** 定义这些函数的门面本身不算调用点。 */
const TS_FACADE = "api/auth/hostCredentials.ts";

/** 前端用模型的路径（个人版也会走到）：文件里必须判 {@link TS_GATE}。 */
const TS_GATED = {
  "api/agent/startAgentStream.ts": "发消息前的凭据预检",
};

/** 前端只属于团队账号的功能（个人版无入口：登录页、邀请、改密都随 ACCOUNT_LOGIN 隐藏）。 */
const TS_ACCOUNT_ONLY = {
  "api/auth/AuthManagerRefresh.ts": "直连 UB / DAB 的 REST token",
  "features/auth/inviteJoin.ts": "加入企业邀请",
  "stores/authAdoptHostSession.ts": "登录后接管宿主会话",
  "stores/authPasswordChange.ts": "账号改密",
  "stores/authSelfNames.ts": "账号实名与显示名（UB）",
};

/** Python：向宿主申请租约的路由常量。 */
const PY_CALL = /\b_ROUTE_CREDENTIAL_LEASE\b/;
const PY_GATE = "is_me_build()";
/** 定义路由常量的文件不算调用点。 */
const PY_DEFINITION = "app/security_proxy/routes.py";
const PY_GATED = {
  "app/credentials/provider.py": "所有租约的唯一来源；个人版给本机租约",
};

function isTestFile(rel) {
  const parts = rel.split("/");
  const base = parts[parts.length - 1];
  return (
    parts.includes("tests") ||
    base === "tests.rs" ||
    base.endsWith("_tests.rs") ||
    base.startsWith("tests_") ||
    base.startsWith("test_")
  );
}

/** 去掉行注释与 `#[cfg(test)] mod … {` 之后的尾部测试模块。 */
function productionText(source) {
  const lines = source.split(/\r?\n/);
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (
      /^#\[cfg\(test\)\]$/.test(trimmed) &&
      /^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+\s*\{/.test(lines[i + 1] ?? "")
    )
      break;
    if (!trimmed.startsWith("//")) kept.push(lines[i]);
  }
  return kept.join("\n");
}

/**
 * 纯函数：`files` 为 `{ rel: source }`（rel 用 `/` 分隔、相对 src-tauri/src）。`exported`：导出树里登记的
 * 文件可能已剥掉或换成 Me 实现，不再报「登记了已不调」，未登记的新调用点照查。
 */
export function brokerCallFailures(files, { exported = false } = {}) {
  const failures = [];
  const seen = new Set();
  for (const [rel, source] of Object.entries(files)) {
    if (isTestFile(rel)) continue;
    const text = productionText(source);
    if (!CALL.test(text)) continue;
    seen.add(rel);
    const gated = GATED[rel];
    if (gated) {
      if (!text.includes(gated.gate))
        failures.push(
          `src-tauri/src/${rel}：${gated.why}在个人版也会走到，必须先判 ${gated.gate} 再要租约`,
        );
    } else if (!(rel in ACCOUNT_ONLY)) {
      failures.push(
        `src-tauri/src/${rel}：新增的 ensure_lease 调用点未登记。个人版没有登录会话会报 CREDENTIAL_NOT_AUTHENTICATED；` +
          "用模型的路径按能力位放行后登记到 GATED，只属于团队账号的功能登记到 ACCOUNT_ONLY 并写明理由（scripts/check-me-broker-calls.mjs）",
      );
    }
  }
  for (const rel of [...Object.keys(GATED), ...Object.keys(ACCOUNT_ONLY)])
    if (!exported && !seen.has(rel))
      failures.push(
        `scripts/check-me-broker-calls.mjs 登记了已不调 ensure_lease 的 ${rel}，请删掉这条`,
      );
  return failures;
}

function isTsTestFile(rel) {
  return (
    /\.(test|spec)\.tsx?$/.test(rel) ||
    rel.split("/").includes("__tests__") ||
    rel.includes("test-utils")
  );
}

function isPyTestFile(rel) {
  const parts = rel.split("/");
  const base = parts[parts.length - 1];
  return (
    parts.includes("tests") ||
    base.startsWith("test_") ||
    base.endsWith("_test.py") ||
    base === "conftest.py"
  );
}

/** 去掉 `//` 行注释与块注释行（前端）。 */
function tsProductionText(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

/** 去掉 `#` 行注释（Python；docstring 里的提及按调用算，写进来的人登记即可）。 */
function pyProductionText(source) {
  return source
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

function registryFailures({
  files,
  isTest,
  strip,
  call,
  skip,
  gated,
  accountOnly,
  gate,
  where,
  label,
  exported = false,
}) {
  const failures = [];
  const seen = new Set();
  for (const [rel, source] of Object.entries(files)) {
    if (rel === skip || isTest(rel)) continue;
    const text = strip(source);
    if (!call.test(text)) continue;
    seen.add(rel);
    if (rel in gated) {
      if (!text.includes(gate))
        failures.push(`${where}/${rel}：${gated[rel]}在个人版也会走到，必须先判 ${gate}`);
    } else if (!(rel in accountOnly)) {
      failures.push(
        `${where}/${rel}：新增的${label}调用点未登记。个人版没有登录会话会报 CREDENTIAL_NOT_AUTHENTICATED；` +
          `用模型的路径判 ${gate} 后登记为必须判能力位的一类，只属于团队账号的功能登记为账号专属并写明理由（scripts/check-me-broker-calls.mjs）`,
      );
    }
  }
  for (const rel of [...Object.keys(gated), ...Object.keys(accountOnly)])
    if (!exported && !seen.has(rel))
      failures.push(
        `scripts/check-me-broker-calls.mjs 登记了已不调${label}的 ${where}/${rel}，请删掉这条`,
      );
  return failures;
}

/** 纯函数：前端，`files` 为 `{ rel: source }`（相对 src/）。 */
export function hostCredentialCallFailures(files, { exported = false } = {}) {
  return registryFailures({
    files,
    exported,
    isTest: isTsTestFile,
    strip: tsProductionText,
    call: TS_CALL,
    skip: TS_FACADE,
    gated: TS_GATED,
    accountOnly: TS_ACCOUNT_ONLY,
    gate: TS_GATE,
    where: "src",
    label: "宿主凭据",
  });
}

/** 纯函数：Python，`files` 为 `{ rel: source }`（相对 python/）。 */
export function leaseRouteFailures(files, { exported = false } = {}) {
  return registryFailures({
    files,
    exported,
    isTest: isPyTestFile,
    strip: pyProductionText,
    call: PY_CALL,
    skip: PY_DEFINITION,
    gated: PY_GATED,
    accountOnly: {},
    gate: PY_GATE,
    where: "python",
    label: "租约路由",
  });
}

/** 终端客户端与 npm 启动器里不许有的：UB / DAB 接口路径、服务器表。 */
const CLIENT_FORBIDDEN = [
  { re: /\/api\/v\d+\//, what: "UB / DAB 的接口路径" },
  { re: /servers\.generated/, what: "服务器表" },
];
/** 进 Me 导出树的 npm 启动器目录：公共核心和 Me 包（团队版的 npm/stabledge/ 在剥离清单里）。 */
export const ME_NPM_DIRS = Object.freeze(["npm/launcher-core", "npm/stabledge-me"]);
/** 上面目录里随团队版剥掉的部分（同 export/me-strip.list）：DAB 下载来源及其单测，不扫。 */
export const ME_NPM_STRIPPED = Object.freeze([
  "npm/launcher-core/lib/sources/dab/",
  "npm/launcher-core/test/dab/",
]);

/** 纯函数：`files` 为 `{ rel: source }`（rel 带上根，如 `tui/src/x.rs`）；测试文件和注释行不算。 */
export function terminalClientFailures(files) {
  const failures = [];
  for (const [rel, source] of Object.entries(files)) {
    const rust = rel.endsWith(".rs");
    if (rust ? isTestFile(rel) : /\.(test|spec)\.[cm]?js$/.test(rel)) continue;
    const text = rust ? productionText(source) : tsProductionText(source);
    for (const { re, what } of CLIENT_FORBIDDEN)
      if (re.test(text))
        failures.push(`${rel}：Me 的终端客户端不许写${what}，要调服务只能经宿主桥`);
  }
  return failures;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "generated",
  "dist",
  "build",
  "target",
]);

function walk(dir, root, out, exts = [".rs"]) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(abs, root, out, exts);
    } else if (exts.some((ext) => entry.name.endsWith(ext)))
      out[path.relative(root, abs).split(path.sep).join("/")] = fs.readFileSync(abs, "utf-8");
  }
  return out;
}

export function brokerCallScan(rustSrc, opts = {}) {
  return brokerCallFailures(walk(rustSrc, rustSrc, {}), opts);
}

/** 三端一起扫：`repoRoot` 下的 src-tauri/src、src、python/app；另查终端客户端与 Me 的 npm 启动器。 */
export function credentialCallScan(repoRoot, opts = {}) {
  const rust = path.join(repoRoot, "src-tauri", "src");
  const web = path.join(repoRoot, "src");
  const py = path.join(repoRoot, "python");
  const clients = {};
  walk(path.join(repoRoot, "tui", "src"), repoRoot, clients);
  for (const dir of ME_NPM_DIRS) {
    const npm = path.join(repoRoot, dir);
    if (fs.existsSync(npm)) walk(npm, repoRoot, clients, [".js", ".mjs", ".cjs"]);
  }
  for (const rel of Object.keys(clients)) {
    if (ME_NPM_STRIPPED.some((prefix) => rel.startsWith(prefix))) delete clients[rel];
  }
  return [
    ...brokerCallScan(rust, opts),
    ...hostCredentialCallFailures(walk(web, web, {}, [".ts", ".tsx"]), opts),
    ...leaseRouteFailures(walk(path.join(py, "app"), py, {}, [".py"]), opts),
    ...terminalClientFailures(clients),
  ];
}
