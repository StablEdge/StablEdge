/**
 * P8-5：桌面端结构门禁。
 *
 * 与 ESLint（eslint.config.js）分工：
 *   - ESLint 静态 import + 已知函数名首参字面量；
 *   - 本脚本补位：动态 import / require、跨文件契约一致、JSON 配置敏感项、
 *     package.json 脚本占位等 ESLint AST 难以表达的项。
 *
 * 输出规范（CI 可直接 grep）：
 *   `<file>:<line> [rule] message`
 *
 * 规则总览见 docs/工程化落地标准.md §13.3 / 改造切片清单 P8-5：
 *   1. tauri-api-*-platform-only：跨进程能力直引白名单（含动态 import）；
 *   2. tauri-plugin-shell-platform-only / tauri-plugin-http-api-only：高危插件直引；
 *   3. magic-* / storage-key-literal / persist-name-literal：魔法值治理
 *      （命令名 / 事件名 / storage key 字面量 / zustand persist name 字面量）；
 *   4. csp-* / capability-*：tauri.conf.json CSP allowlist 基线锁 +
 *      capabilities/*.json `http:default.allow` allowlist 基线锁（评审修订
 *      p8d2-csp-allowlist / p8d2-cap-http-allow / p8d3-csp-unknown-directive /
 *      p8d3-http-default-string / p8d4-csp-duplicate / p8d4-csp-required）；
 *      新增 origin 必须改对应 allowlist 常量并经评审登记，未治理 directive
 *      一旦出现高危 source / 具体 origin 也 hard fail；`http:default` 禁止
 *      以字符串简写出现，必须使用对象形态登记 allow URL 列表；CSP 同名
 *      directive 不允许重复声明（避免后段 source 被误判为唯一权威值）；
 *      `default-src` / `script-src` / `connect-src` 必须显式存在；
 *   5. version-mismatch：package.json / Cargo.toml / tauri.conf.json / pyproject.toml /
 *      installer/Cargo.toml（安装器外壳）一致；
 *   6. script-placeholder / script-missing：package.json scripts 必备且非占位；
 *   7. command-policy-*：generate_handler! / CMD / command-policy.json 三方对齐 +
 *      三侧自身重复项 hard fail（评审修订 p8d2-policy-dups）；注册清单跨
 *      `src-tauri/src/command_registry/` 各领域文件汇总，入口与宏链结构同样受检。
 *
 * P7 阶段已落地的增补规则：
 *   - `checkLocHardLimits`（P7-7/PR-W2）：>=500 行硬上限按工作树实时
 *     扫描结果计算（兜底 baseline 漂移），与 docs/loc-exceptions.json
 *     单点登记双向校验；docs/loc-baseline.json 仅作对账面，差异 emit
 *     `loc-baseline-out-of-date` 提示刷新（不静默放行）。
 *   - `checkSunsetTargetsListed`（P7-7/PR-W4）：源码 `Sunset target: P10`
 *     marker 与 docs/sunset-targets.md 双向一致。
 *   - `checkThemeTokenEscapes`：调色板类、`dark:`、任意色值、任意像素、
 *     任意阴影 `shadow-[…]`、任意圆角 `rounded-[…]` 相对
 *     `docs/theme-token-baseline.json` 只减不增（docs/皮肤常量化方案.md PR0）。
 *
 * 不在本脚本实现、登记为后续切片的规则：
 *   - 前端过渡目录只减不增（P6）；
 *   - 依赖方向扫描（P6）；
 *   - 错误码字面量扫描 `new Error("DOMAIN_*_*")` 旁路检测（P6/P7）；
 *   - 抽 `scripts/lib/loc-scan.{ts,mjs}` 共享模块替代当前
 *     `check-structure.ts` 与 `refresh-loc-baseline.mjs` 的平行实现
 *     （P11+；P7 二次评审 finding N7 登记，详见 §LOC 实时扫描区）。
 * 上述项不允许在脚本注释或文档中暗示"已落地"，避免承诺过度。
 *
 * 误报 / 漏报策略：
 *   - 误报：所有规则都附带"白名单清单"，统一在文件顶端常量集中维护，
 *     禁止"按目录整片忽略"；新增白名单必须写入原因；
 *   - 漏报：动态拼接命令名 / 模板字符串 import 等"字面量解析失败"的场景，
 *     在 README + 错误信息中注明"判定不到的写法本身违反 §2.5 / §7.4"，
 *     评审线兜底；
 *   - 测试文件：允许 magic 字面量做锁值（与 ESLint 同步）。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APP_WEBVIEW_ALLOWLIST,
  evaluateCapabilityFile,
  sameWebviews,
} from "./capability-scope.mjs";
import { collectCmdTables, findCmdDuplicates, isSplitTableFile } from "./cmd-tables.mjs";
import { evaluateSurfacePolicy } from "./command-surface.mjs";
import { isCodegenArtifact } from "./loc-codegen-exclude.mjs";
import { evaluatePanicStrategy, readPanicStrategyFiles } from "./check-panic-strategy.mjs";
import { BUILD_CHANNEL, releaseHandoffNotice, resolveBuildChannel } from "./release-channel.mjs";
import {
  evaluateIconSlots,
  evaluateLucideImports,
  ICON_SLOTS_FILE,
  isTestPath,
} from "./check-theme-icons.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, "..");

interface Problem {
  file: string;
  line: number;
  rule: string;
  message: string;
}

const problems: Problem[] = [];

function rel(p: string): string {
  return path.relative(DESKTOP_ROOT, p).replaceAll("\\", "/");
}

function report(rule: string, file: string, message: string, line = 0): void {
  problems.push({ rule, file: rel(file), message, line });
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === "dist" || ent.name === "target") continue;
      out.push(...walkFiles(fp, exts));
      continue;
    }
    if (exts.some((e) => ent.name.endsWith(e))) out.push(fp);
  }
  return out;
}

function isTestFile(relPath: string): boolean {
  return relPath.endsWith(".test.ts") || relPath.endsWith(".test.tsx");
}

/**
 * 粗略剥掉块注释与行注释，避免 docstring / 示例片段里出现的
 * `import("@tauri-apps/...")` / `invokeCommand("...")` 被识别为真实违规。
 *
 * 实现注意：先把 `//` 之前的字符尽量保留，避免误吃 URL 里的 `://`。这是
 * P8-5 漏报策略下的宽松剥除——理论上字符串字面量内部的 `//` 会被错剥，
 * 但本脚本随后做的所有 import / 调用匹配都需要跨字符串边界，副作用可忽略。
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

// ────────────────────────────────────────────────────────────────────────────
// 跨进程能力直引白名单（§7.4）
// ────────────────────────────────────────────────────────────────────────────

interface ImportRule {
  pkg: string;
  allowed: ReadonlySet<string>;
  rule: string;
  rationale: string;
}

const PLATFORM_INVOKE = "src/platform/invoke.ts";
const PLATFORM_LISTEN = "src/platform/listen.ts";
const PLATFORM_EMIT = "src/platform/emit.ts";
const PLATFORM_DIALOG = "src/platform/dialog.ts";

const TAURI_IMPORT_RULES: ImportRule[] = [
  {
    pkg: "@tauri-apps/api/core",
    allowed: new Set([PLATFORM_INVOKE]),
    rule: "tauri-api-core-platform-only",
    rationale: "跨进程 invoke 入口必须经 src/platform/invoke.ts 收敛（§7.4）。",
  },
  {
    pkg: "@tauri-apps/api/event",
    allowed: new Set([PLATFORM_LISTEN, PLATFORM_EMIT]),
    rule: "tauri-api-event-platform-only",
    rationale: "跨进程事件入口必须经 src/platform/listen.ts / emit.ts 收敛（§7.4）。",
  },
  {
    pkg: "@tauri-apps/plugin-dialog",
    allowed: new Set([PLATFORM_DIALOG]),
    rule: "tauri-plugin-dialog-platform-only",
    rationale: "系统对话框必须经 src/platform/dialog.ts 收敛，不允许业务文件直引（§7.4）。",
  },
  {
    pkg: "@tauri-apps/plugin-shell",
    // P6-2a：plugin-shell 的"打开外部链接 / 路径"能力已统一收口到
    // `src/platform/shell.ts`；不再保留 `markdownConfig.ts` 单点豁免。
    // capability 端仍只授予 `shell:allow-open`（§3.1），新增其它子能力前
    // 必须先扩 capability 再扩本白名单。
    allowed: new Set(["src/platform/shell.ts"]),
    rule: "tauri-plugin-shell-platform-only",
    rationale:
      "外部链接 / 路径打开必须经 src/platform/shell.ts 收敛；不允许业务文件直引（§7.4，capability 仅 shell:allow-open）。",
  },
  {
    pkg: "@tauri-apps/plugin-http",
    // 评审修订（p8r3-plugin-http）：plugin-http 是"绕过浏览器 CORS/CSP"的
    // 网络出口。`apiClient` / 网络注册 / 鉴权 / 视频任务都需要这层 fetch；
    // 当前把 `src/api/*` 四个文件登记为"网络边界"白名单，禁止业务组件
    // 或 stores 自行直引扩散。
    //
    // P6-4：`AuthManager.ts` / `serverRegistry.ts` 从扁平 `src/api/` 迁到
    // `src/api/auth/`；本白名单只同步路径，不放宽规则类型。HTTP 收口到
    // `src/platform/http.ts` 仅作观察项，待 API 域目录稳定后再独立切片评估。
    //
    // `auth/userBackend.ts`（企业认证 op 分发）新增登记：该层必须同时读业务码
    // 与 HTTP 状态码才能分流 4506（未实名）/ 4219 / 4220（refresh 重放），而
    // `apiClient.requestWithRetry` 在 `!resp.ok` 时已把响应体榨成一句话抛掉，
    // 并且会对 401 自动 refresh 重试（把"密码错误"误判成 token 过期）。
    allowed: new Set([
      "src/api/client.ts",
      "src/api/auth/AuthManager.ts",
      "src/api/auth/serverRegistry.ts",
      "src/api/auth/userBackend.ts",
      "src/api/storageClient.ts",
      "src/api/videoApi.ts",
      "src/api/staticUpdatePolicy.ts",
    ]),
    rule: "tauri-plugin-http-api-only",
    rationale:
      "@tauri-apps/plugin-http 仅允许在 src/api/ 下已登记的网络边界文件中使用；非整个 src/api/ 可直引——其他业务文件必须经 API 边界转发（§7.4）。",
  },
];

const IMPORT_RE = /(?:^|[^A-Za-z0-9_$])(?:from\s+|import\s*\(|require\s*\()\s*["']([^"'`\n]+)["']/g;

function checkCrossProcessImports(): void {
  const srcDir = path.join(DESKTOP_ROOT, "src");
  const files = walkFiles(srcDir, [".ts", ".tsx"]);
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    let m: RegExpExecArray | null;
    IMPORT_RE.lastIndex = 0;
    while ((m = IMPORT_RE.exec(text)) !== null) {
      const target = m[1];
      for (const rule of TAURI_IMPORT_RULES) {
        if (target !== rule.pkg) continue;
        if (rule.allowed.has(fileRel)) continue;
        report(
          rule.rule,
          file,
          `imports "${target}" outside platform whitelist (${[...rule.allowed].join(", ") || "(none)"}): ${rule.rationale}`,
          lineOf(text, m.index),
        );
      }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 魔法值治理（§2.5）
// ────────────────────────────────────────────────────────────────────────────

const MAGIC_LITERAL_RULES: ReadonlyArray<{ fn: string; rule: string }> = [
  { fn: "invokeCommand", rule: "magic-invoke-command" },
  { fn: "invokeCmd", rule: "magic-invoke-cmd" },
  { fn: "invoke", rule: "magic-invoke-raw" },
  { fn: "listenHostEvent", rule: "magic-listen-host-event" },
  { fn: "listenUiEvent", rule: "magic-listen-ui-event" },
  { fn: "listenTauriEvent", rule: "magic-listen-tauri-event" },
  { fn: "emitUiEvent", rule: "magic-emit-ui-event" },
  { fn: "listen", rule: "magic-listen-raw" },
  { fn: "emit", rule: "magic-emit-raw" },
  { fn: "emitTo", rule: "magic-emit-to-raw" },
];

/**
 * 魔法值规则白名单：
 *   - 常量定义点：自身写字面量是常量字典的本职；
 *   - platform 入口：被允许直引 Tauri 包，自然也被允许在调用 `invoke` /
 *     `listen` 等原始函数时传字面量，因为它们承担"字面量 → 强类型常量"的
 *     转译（实际上 platform 文件里这些函数也都套了一层泛型/常量）。
 */
const MAGIC_FILE_WHITELIST: ReadonlySet<string> = new Set([
  PLATFORM_INVOKE,
  PLATFORM_LISTEN,
  PLATFORM_EMIT,
  PLATFORM_DIALOG,
  // P6-2a 起 `src/platform/shell.ts` 是跨进程 shell 能力收敛点，与
  // invoke/listen/emit/dialog 同级；当前文件未消费 invoke/listen 字面量，
  // 但保留在 platform 入口豁免集合中，避免后续在该文件内为新能力补
  // `invoke(CMD.X, ...)` 等调用时被 magic-* 误伤。
  "src/platform/shell.ts",
  "src/platform/commands.ts",
  "src/platform/events.ts",
  "src/platform/errorCodes.ts",
  "src/platform/sidecar.ts",
  "src/platform/storage.ts",
  "src/platform/log.ts",
]);

function checkLiteralFirstArg(): void {
  const srcDir = path.join(DESKTOP_ROOT, "src");
  const files = walkFiles(srcDir, [".ts", ".tsx"]);
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    if (MAGIC_FILE_WHITELIST.has(fileRel)) continue;
    if (isTestFile(fileRel)) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    for (const r of MAGIC_LITERAL_RULES) {
      // (?<![\w$.])fn\s*\(\s*("...|'...|`...无 ${...}`)
      const re = new RegExp(
        String.raw`(?<![A-Za-z0-9_$.])` +
          r.fn +
          String.raw`\s*\(\s*(?:"[^"\n]*"|'[^'\n]*'|` +
          "`[^`$\n]*`" +
          String.raw`)`,
        "g",
      );
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        report(
          r.rule,
          file,
          `${r.fn}(...) first argument is a string literal; use the corresponding constant table (CMD / EVENT / TAURI_EVENT) per §2.5.`,
          lineOf(text, m.index),
        );
      }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// localStorage / sessionStorage key 字面量（§2.5）
// ────────────────────────────────────────────────────────────────────────────

const STORAGE_KEY_WHITELIST: ReadonlySet<string> = new Set([
  // 锁值文件 / 常量定义 / platform 入口允许字面量。
  "src/platform/storage.ts",
  "src/stores/authPersistence.ts",
  "src/stores/chatPersistence.ts",
  "src/stores/uiPreferencesStore.ts",
  "src/stores/themeStore.ts",
  "src/stores/configStore.ts",
  // P8-5 阶段性债务：以下文件仍含 localStorage 字面量 key，需要在后续切片
  // 改为 platform/storage.ts 提供的 typed key 字典。本白名单本身就是待清算
  // 清单；新增任何业务文件落入这里都必须显式登记理由。
  //
  // P7-1：`src/api/client.ts` / `src/api/auth/serverRegistry.ts` 已迁到
  // `STORAGE_KEY.SE_ACTIVE_URL` / `STORAGE_KEY.SE_ACTIVE_SERVER_V2`，从白
  // 名单移除；`AuthManager.ts` / `modelStore.ts` 现仅含 legacy 注释，扫描
  // 规则只匹配真实调用，本来就不会命中——但为减少配置噪音，本步同时清掉
  // 它们的预防性条目。后续如再有 store / api 文件直引 localStorage 字面
  // 量，必须先迁到 `STORAGE_KEY` 再视情况评估白名单。
]);

function checkStorageKeyLiteral(): void {
  const srcDir = path.join(DESKTOP_ROOT, "src");
  const files = walkFiles(srcDir, [".ts", ".tsx"]);
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    if (STORAGE_KEY_WHITELIST.has(fileRel)) continue;
    if (isTestFile(fileRel)) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    const re =
      /\b(?:localStorage|sessionStorage)\s*\.\s*(?:getItem|setItem|removeItem)\s*\(\s*(?:"[^"\n]+"|'[^'\n]+')/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      report(
        "storage-key-literal",
        file,
        `web-storage 字面量 key 必须封装为 platform/storage.ts 的 typed key（§2.5）。`,
        lineOf(text, m.index),
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Zustand persist({ name }) 字面量（P7-1 软规则）
// ────────────────────────────────────────────────────────────────────────────

/**
 * P7-1：`persist({ name: "..." })` 与 `localStorage.*(key, ...)` 同样产生
 * web-storage 字面量；之前被 storage-key-literal 漏过——后者只匹配
 * `localStorage.getItem` / `setItem` / `removeItem` 直接写法，对 zustand
 * 中间件内部走的 `setItem` 不可见。
 *
 * 本规则把 `persist({ name: "..." })` 的字面量入口收口到
 * `PERSIST_KEY` 真源；定义点（`platform/storage.ts`）天然豁免，调用方必
 * 须 `name: PERSIST_KEY.X`。
 */
const PERSIST_NAME_WHITELIST: ReadonlySet<string> = new Set(["src/platform/storage.ts"]);

function checkPersistNameLiteral(): void {
  const srcDir = path.join(DESKTOP_ROOT, "src");
  const files = walkFiles(srcDir, [".ts", ".tsx"]);
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    if (PERSIST_NAME_WHITELIST.has(fileRel)) continue;
    if (isTestFile(fileRel)) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    // 匹配 `persist( ... { name: "..." } ...)`；同行或跨行均可。
    const re = /\bpersist\s*\(\s*[\s\S]*?name\s*:\s*("[^"\n]+"|'[^'\n]+')/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      report(
        "persist-name-literal",
        file,
        `zustand persist({ name: "..." }) 字面量必须改用 platform/storage.ts 中的 PERSIST_KEY 常量（§2.5 / P7-1）。`,
        lineOf(text, m.index),
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// CSP 敏感项（§3.2）
// ────────────────────────────────────────────────────────────────────────────

interface CspSpec {
  raw: string;
  directives: Map<string, string[]>;
  duplicates: string[];
}

/**
 * 评审修订（p8d4-csp-duplicate）：CSP 同名 directive 之前用 `Map.set` 直接
 * 覆盖，导致 `connect-src https://evil; connect-src 'self'` 这类配置只检查
 * 最后一段、前面的高风险 source 静默漏报。这里改为：首段保留进 Map（让
 * allowlist 检查继续按原语义跑），重复声明全部记入 `duplicates` 数组并由
 * `checkTauriConfigCsp` hard fail，强制每个 directive 单一权威定义（§3.2）。
 */
function parseCsp(raw: string): CspSpec {
  const directives = new Map<string, string[]>();
  const duplicates = new Set<string>();
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...sources] = trimmed.split(/\s+/);
    if (directives.has(name)) {
      duplicates.add(name);
      continue;
    }
    directives.set(name, sources);
  }
  return { raw, directives, duplicates: [...duplicates].sort() };
}

/**
 * 评审修订（p8d4-csp-required）：CSP 关键 directive 缺失时浏览器会回退到
 * `default-src` 或允许任意 source；之前脚本对缺失值只是按空数组处理，等于
 * 默默放行。这里把 `default-src` / `script-src` / `connect-src` 列为必需
 * directive，缺失即 hard fail（§3.2 第 1/2 条已明文要求 `script-src 'self'`
 * 与 `connect-src` 显式限制）。`object-src` / `style-src` 等仍允许显式不
 * 设置——其约束由 allowlist 内置的"出现即检查"语义承担。
 */
const REQUIRED_CSP_DIRECTIVES: ReadonlyArray<string> = ["default-src", "script-src", "connect-src"];

/**
 * 评审修订（p8d2-csp-allowlist）：CSP allowlist 基线锁。
 *
 * 只列宽泛 scheme（`https:` / `http:` / `*`）作为黑名单，无法拦住"新增具体
 * 外部 origin"这类高风险变更（典型场景：往 connect-src 里偷偷塞调试或商业
 * 三方 endpoint）。这里把每个治理 directive 改为**显式 allowlist**：当前
 * `tauri.conf.json` 实际值即基线，未在 allowlist 内的 source 一律 hard fail。
 *
 * 修改 allowlist 本身需要在 PR 中显式提交，从而暴露在评审视野内；这是 §3.2
 * "新增域名必须显式列出 + 发版前 review" 的机器化形式。
 *
 * 不在 allowlist 内的 directive（例如 worker-src）继续保留原黑名单逻辑，
 * 避免对未声明 directive 误报。
 */
const CSP_ALLOWLIST: Record<string, ReadonlySet<string>> = {
  "default-src": new Set(["'self'"]),
  "script-src": new Set(["'self'"]),
  "worker-src": new Set(["'self'", "blob:"]),
  "style-src": new Set(["'self'", "'unsafe-inline'"]),
  "img-src": new Set(["'self'", "data:", "blob:", "https://asset.localhost", "asset://localhost"]),
  "media-src": new Set([
    "'self'",
    "data:",
    "blob:",
    "https://asset.localhost",
    "asset://localhost",
    // 云盘预览协议 stabledge-cloud-preview（只认不透明 token、只供工作区窗口），有意扩展。
    "http://stabledge-cloud-preview.localhost",
    "stabledge-cloud-preview://localhost",
  ]),
  "font-src": new Set(["'self'", "data:"]),
  "connect-src": new Set([
    "'self'",
    "https://stabledge.com",
    "http://localhost:*",
    "http://127.0.0.1:*",
    "https://tauri.localhost",
    "https://asset.localhost",
    // Tauri 2 IPC 自定义协议（Windows 上为 http://ipc.localhost）；缺了会被 CSP 拦下退回 postMessage。
    "ipc:",
    "http://ipc.localhost",
  ]),
  // Plugin Workspace 嵌入 Host 随机 loopback 端口签发的短期资源会话；blob:
  // 仅承载已鉴权下载到本地内存的云知识库 PDF 预览，不开放外部 origin。
  // stabledge-cloud-preview：云盘 PDF 预览改走本地协议 URL（有意扩展，同上 media-src）。
  "frame-src": new Set([
    "'self'",
    "blob:",
    "http://127.0.0.1:*",
    "http://stabledge-cloud-preview.localhost",
    "stabledge-cloud-preview://localhost",
  ]),
  "object-src": new Set(["'self'", "'none'"]),
};

function checkTauriConfigCsp(): void {
  const tauriConfPath = path.join(DESKTOP_ROOT, "src-tauri", "tauri.conf.json");
  if (!fs.existsSync(tauriConfPath)) {
    report("tauri-conf-missing", tauriConfPath, "src-tauri/tauri.conf.json 缺失。");
    return;
  }
  const conf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8")) as Record<string, unknown>;
  const security = (conf.app as Record<string, unknown> | undefined)?.security as
    | Record<string, unknown>
    | undefined;
  const cspRaw = security?.csp;
  if (typeof cspRaw !== "string" || cspRaw.length === 0) {
    report("csp-missing", tauriConfPath, "tauri.conf.json `app.security.csp` 必须为非空字符串。");
    return;
  }
  const csp = parseCsp(cspRaw);

  // 评审修订（p8d4-csp-duplicate）：duplicate directive hard fail。
  for (const directive of csp.duplicates) {
    report(
      "csp-duplicate-directive",
      tauriConfPath,
      `CSP directive "${directive}" 出现多次声明；同一 directive 必须在 csp 字符串中单一定义，避免后段 source 被误判为唯一权威值（§3.2）。`,
    );
  }

  // 评审修订（p8d4-csp-required）：关键 directive 必须显式声明。
  for (const directive of REQUIRED_CSP_DIRECTIVES) {
    if (!csp.directives.has(directive)) {
      report(
        "csp-required-directive-missing",
        tauriConfPath,
        `CSP directive "${directive}" 必须在 tauri.conf.json app.security.csp 中显式声明（§3.2）。`,
      );
    }
  }

  // script-src 单独保留更严格的硬黑名单：即使 allowlist 被人为改宽，仍强制
  // 拦住 `'unsafe-eval'` / `'unsafe-inline'` / `*` 这三类高危项。
  const scriptSrc = csp.directives.get("script-src") ?? [];
  for (const dangerous of ["'unsafe-eval'", "'unsafe-inline'", "*"]) {
    if (scriptSrc.includes(dangerous)) {
      report(
        "csp-script-src-unsafe",
        tauriConfPath,
        `script-src 不允许出现 ${dangerous}（§3.2）。`,
      );
    }
  }
  const objectSrc = csp.directives.get("object-src");
  if (objectSrc && objectSrc.some((s) => s === "*")) {
    report("csp-object-src-wildcard", tauriConfPath, "object-src 不允许使用通配符（§3.2）。");
  }

  for (const [directive, allowed] of Object.entries(CSP_ALLOWLIST)) {
    const sources = csp.directives.get(directive);
    if (!sources) continue;
    for (const src of sources) {
      // 宽泛 scheme / 通配符仍单独报，提供更精确的错误归类。
      if (src === "https:" || src === "http:" || src === "*") {
        report(
          "csp-broad-source",
          tauriConfPath,
          `${directive} 出现宽泛 scheme/通配符 "${src}"；新增域名必须显式列出（§3.2）。`,
        );
        continue;
      }
      if (!allowed.has(src)) {
        report(
          "csp-source-not-allowlisted",
          tauriConfPath,
          `${directive} 含未登记 source "${src}"；新增 origin 必须先写入 scripts/check-structure.ts 的 CSP_ALLOWLIST 并经评审登记（§3.2）。`,
        );
      }
    }
  }

  // 评审修订（p8d3-csp-unknown-directive）：CSP_ALLOWLIST 之外的 directive
  // （例如 worker-src / frame-src / form-action）仍可能带宽泛 scheme 或具体
  // 外部 origin 引入新攻击面。这里对未治理 directive 做两层兜底：
  //   (a) 拦住 `'unsafe-inline'` / `'unsafe-eval'` / `*` / `https:` / `http:`；
  //   (b) 出现具体 origin（http(s)://...）即报"未治理 directive"，提示先把
  //       该 directive 加进 CSP_ALLOWLIST 再登记 source，避免悄悄绕过基线锁。
  const KNOWN_DANGEROUS_SOURCES = new Set([
    "'unsafe-inline'",
    "'unsafe-eval'",
    "*",
    "https:",
    "http:",
  ]);
  for (const [directive, sources] of csp.directives) {
    if (Object.prototype.hasOwnProperty.call(CSP_ALLOWLIST, directive)) continue;
    for (const src of sources) {
      if (KNOWN_DANGEROUS_SOURCES.has(src)) {
        report(
          "csp-unknown-directive-dangerous-source",
          tauriConfPath,
          `未治理 directive ${directive} 出现高危 source "${src}"；先把该 directive 加进 scripts/check-structure.ts 的 CSP_ALLOWLIST 并显式登记可接受 source（§3.2）。`,
        );
        continue;
      }
      // 任何 `<scheme>://<origin>` 形式的具体 endpoint 也走 unknown-directive
      // 通道，强制把 directive 提升为治理对象。`'self'` / `'none'` / `data:`
      // / `blob:` / `'<keyword>'` 这类标准关键字与 data 协议则无需告警。
      if (/^https?:\/\//.test(src) || /^[a-z][a-z0-9+.-]*:\/\//.test(src)) {
        report(
          "csp-unknown-directive-origin",
          tauriConfPath,
          `未治理 directive ${directive} 含具体 origin "${src}"；新增 origin 必须先把 directive 加进 scripts/check-structure.ts 的 CSP_ALLOWLIST 并经评审登记（§3.2）。`,
        );
      }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// capabilities/*.json 敏感项（§3.1）
// ────────────────────────────────────────────────────────────────────────────

interface CapabilityFile {
  identifier?: string;
  windows?: string[];
  webviews?: string[];
  permissions?: Array<string | { identifier?: string; allow?: unknown[] }>;
}

/**
 * 评审修订（p8d2-cap-http-allow）：`http:default` 必须配套显式 `allow` URL
 * 白名单（§3.1 第一层第 2 条）。这里再把允许出现的 URL 集中收口成 allowlist
 * 基线锁，避免后续 PR 把"新增内网/调试 IP"偷偷塞进 capability。
 *
 * 与 CSP_ALLOWLIST 同样的语义：修改本常量本身需要在 PR 中显式提交，从而进入
 * 评审视野；新增任何条目必须配合发版前 review。
 */
const CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST: ReadonlySet<string> = new Set([
  "https://stabledge.com",
  "https://stabledge.com:*",
  "http://127.0.0.1:*",
  "http://localhost:*",
]);

/**
 * Me 独有的网络权限：写在 tauri.me.conf.json 的 `app.security.capabilities` 内联 capability 里，
 * 团队版不带（版本差异只放版本那一边）。目前只有静态更新策略 update-policy.json
 * （先 GitHub 最新 Release 附件，再国内备用地址 stabledge.cn/me/；plugin-http 只校验首个地址，
 * 跳转由宿主跟随）。
 */
const ME_CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST: ReadonlySet<string> = new Set([
  "https://stabledge.cn/me/*",
  "https://github.com/stabledge/*",
]);
const ME_TAURI_CONFIG = path.join(DESKTOP_ROOT, "src-tauri", "tauri.me.conf.json");

/**
 * tauri.me.conf.json 写了 `app.security.capabilities` 就只启用列出的那些：
 * capabilities/ 下每个文件的 identifier 都必须列上（否则团队版新加的权限 Me 悄悄没有），
 * 内联项只许 webviews = 应用自有 webview、权限只许 http:default 且 url 在 Me 白名单里。
 */
function checkMeCapabilities(): void {
  if (!fs.existsSync(ME_TAURI_CONFIG)) return;
  const fp = ME_TAURI_CONFIG;
  const entries = (
    JSON.parse(fs.readFileSync(fp, "utf-8")) as {
      app?: { security?: { capabilities?: unknown[] } };
    }
  ).app?.security?.capabilities;
  if (!Array.isArray(entries)) return;
  const dir = path.join(DESKTOP_ROOT, "src-tauri", "capabilities");
  const listed = new Set(entries.filter((e): e is string => typeof e === "string"));
  for (const ent of fs.readdirSync(dir)) {
    if (!ent.endsWith(".json") || ent === "dev.json") continue;
    const id = (JSON.parse(fs.readFileSync(path.join(dir, ent), "utf-8")) as CapabilityFile)
      .identifier;
    if (typeof id === "string" && !listed.has(id)) {
      report("me-capability-missing", fp, `Me 的 capabilities 漏列了 ${ent}（${id}）。`);
    }
  }
  for (const entry of entries) {
    if (typeof entry === "string") continue;
    const cap = entry as CapabilityFile & { webviews?: unknown };
    const webviews = Array.isArray(cap.webviews) ? [...(cap.webviews as string[])].sort() : [];
    if (cap.windows !== undefined || webviews.join() !== [...APP_WEBVIEW_ALLOWLIST].sort().join()) {
      report("me-capability-scope", fp, "Me 内联 capability 只许 webviews = main、workspace-*。");
    }
    for (const perm of Array.isArray(cap.permissions) ? cap.permissions : []) {
      const urls =
        typeof perm !== "string" && perm.identifier === "http:default" && Array.isArray(perm.allow)
          ? perm.allow.map((a) => (a as { url?: unknown }).url)
          : null;
      if (!urls || urls.length === 0) {
        report(
          "me-capability-permission",
          fp,
          "Me 内联 capability 只许带 http:default（对象形态）。",
        );
        continue;
      }
      for (const url of urls) {
        if (typeof url !== "string" || !ME_CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST.has(url)) {
          report("me-capability-url", fp, `Me 内联 capability 出现未登记 url "${String(url)}"。`);
        }
      }
    }
  }
}

function checkCapabilities(): void {
  const dir = path.join(DESKTOP_ROOT, "src-tauri", "capabilities");
  if (!fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir)) {
    if (!ent.endsWith(".json")) continue;
    // 注：command-policy.json 已迁出 capabilities/ 目录到 src-tauri/ 根；
    // Tauri 2 的 build script 会把 `capabilities/*.json` 全部当作 capability
    // schema 解析，不识别 schema 的文件会让 cargo build hard fail（缺
    // `identifier`）。命令登记册作为 P8-5a 的非-Tauri 元数据，必须放在
    // capabilities/ 之外，由 checkCommandPolicy 单独校验。
    const fp = path.join(dir, ent);
    let cap: CapabilityFile;
    try {
      cap = JSON.parse(fs.readFileSync(fp, "utf-8")) as CapabilityFile;
    } catch (e) {
      report("capability-json-invalid", fp, `capability JSON 解析失败：${(e as Error).message}`);
      continue;
    }
    // 作用域只许按 webview 白名单授权：`windows` 命中的窗口会把权限漏给挂在下面的
    // 浏览器标签 / 插件网页子 WebView；另按文件锁 webviews，插件窗口壳页不得拿 core:default /
    // core:event / core:window / core:webview（Q140）。判定见 scripts/capability-scope.mjs。
    for (const p of evaluateCapabilityFile(ent, cap)) report(p.rule, fp, p.message);
    if (!Array.isArray(cap.permissions)) {
      report(
        "capability-permissions-missing",
        fp,
        "capability `permissions` 必须是显式列表（§3.1）。",
      );
      continue;
    }
    for (const perm of cap.permissions) {
      const id = typeof perm === "string" ? perm : perm.identifier;
      if (typeof id !== "string") continue;
      // 危险通配：`shell:default` / `shell:*` / `fs:*` / `http:*` 不允许；
      // `core:default` 与 `dialog:default` 当前在 §3.1 接受。
      if (id === "shell:default" || id === "shell:*") {
        report(
          "capability-shell-broad",
          fp,
          `permission "${id}" 过宽，shell 域只允许 shell:allow-open（§3.1）。`,
        );
      }
      if (id === "fs:default" || id === "fs:*") {
        report(
          "capability-fs-default",
          fp,
          `permission "${id}" 过宽；fs 操作必须经宿主自定义 command（§3.1）。`,
        );
      }
      if (id === "http:*") {
        report(
          "capability-http-wildcard",
          fp,
          `permission "${id}" 过宽；http:default 必须配套显式 allow URL 列表（§3.1）。`,
        );
      }

      // 评审修订（p8d2-cap-http-allow / p8d3-http-default-string）：
      // http:default 必须显式带非空 allow 列表，且每个 allow.url 必须在
      // CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST 中登记。
      //
      // 字符串形态 `"http:default"` 等价于"无 allow 约束"——即 Tauri 默认放通
      // 所有上游，这与 §3.1 "http:default 必须配套显式 allow URL 列表" 直接
      // 冲突。这里 hard fail，强制使用 `{ identifier, allow: [...] }` 对象形态。
      if (id === "http:default" && typeof perm === "string") {
        report(
          "capability-http-default-string-form",
          fp,
          `permission "http:default" 不允许以字符串形态出现（会绕过 allow URL 校验）；必须改为 \`{ "identifier": "http:default", "allow": [{ "url": "..." }, ...] }\`，且每条 url 在 scripts/check-structure.ts 的 CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST 中登记（§3.1）。`,
        );
        continue;
      }
      if (id === "http:default" && typeof perm !== "string") {
        const allowList = perm.allow;
        if (!Array.isArray(allowList) || allowList.length === 0) {
          report(
            "capability-http-default-empty-allow",
            fp,
            `permission "http:default" 必须配置非空的 allow URL 列表（§3.1）。`,
          );
          continue;
        }
        for (const entry of allowList) {
          if (
            !entry ||
            typeof entry !== "object" ||
            typeof (entry as { url?: unknown }).url !== "string"
          ) {
            report(
              "capability-http-allow-shape",
              fp,
              `permission "http:default" 的 allow 项形状必须为 { url: string }（§3.1）。`,
            );
            continue;
          }
          const url = (entry as { url: string }).url;
          if (!CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST.has(url)) {
            report(
              "capability-http-allow-not-allowlisted",
              fp,
              `permission "http:default" 出现未登记 url "${url}"；新增 origin 必须先写入 scripts/check-structure.ts 的 CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST 并经评审登记（§3.1）。`,
            );
          }
        }
      }
    }
  }
}

/**
 * dev 覆盖模板 `scripts/dev-capability.json.example` 的 `webviews` 必须与 default.json
 * 一致（2026-10-28 V29 起比较 windows，P8 起改比较 webviews）。模板曾漏掉 `workspace-*`，
 * 「新建窗口」拿不到内网 http allow，dev / internal 下显示「无法连接到任何服务器」。模板只作
 * 复制源、不进发版，allow URL 不在这里审（本地 dev.json 仍由 checkCapabilities 与 check:release 管）；
 * 作用域规则本身对模板同样适用。
 */
function checkDevCapabilityTemplateWindows(): void {
  const templatePath = path.join(DESKTOP_ROOT, "scripts", "dev-capability.json.example");
  const defaultPath = path.join(DESKTOP_ROOT, "src-tauri", "capabilities", "default.json");
  if (!fs.existsSync(templatePath) || !fs.existsSync(defaultPath)) return;
  let template: CapabilityFile;
  let defaults: CapabilityFile;
  try {
    template = JSON.parse(fs.readFileSync(templatePath, "utf-8")) as CapabilityFile;
    defaults = JSON.parse(fs.readFileSync(defaultPath, "utf-8")) as CapabilityFile;
  } catch (e) {
    report(
      "capability-json-invalid",
      templatePath,
      `capability JSON 解析失败：${(e as Error).message}`,
    );
    return;
  }
  for (const p of evaluateCapabilityFile(path.basename(templatePath), template)) {
    report(p.rule, templatePath, p.message);
  }
  if (!sameWebviews(defaults.webviews, template.webviews)) {
    const expected = JSON.stringify([...(defaults.webviews ?? [])].sort());
    const actual = JSON.stringify([...(template.webviews ?? [])].sort());
    report(
      "dev-capability-template-windows-mismatch",
      templatePath,
      `dev 覆盖模板的 webviews ${actual} 与 capabilities/default.json 的 ${expected} 不一致；新建窗口会被 Tauri HTTP 插件拒绝（§3.1）。`,
    );
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 服务器表 ↔ Tauri allowlist 交叉断言（2026-06-02 网络连通回归根治）
// ────────────────────────────────────────────────────────────────────────────

/**
 * 根因复盘：[`src/api/auth/serverRegistry.ts`] 的加密服务器表把主后端 /
 * agent 网关 host 钉死，前端 `autoRoute()` 只会探测这些 host；而 CSP
 * `connect-src` 与 `capabilities` 的 `http:default.allow` 是**手维**白名单，
 * 二者之间此前没有任何机器校验。曾发生"为过结构门禁删掉 connect-src/allow
 * 里的内网 host → autoRoute 探测被 CSP/capability 拦截 → 前端报『无法连接到
 * 任何服务器』"的回归，而本脚本当时只查"配置里出现的 source 是否登记"，查不
 * 到"服务器表仍然需要的 host 是否还被放通"。
 *
 * 这里把服务器表解出来，断言它需要的每个 origin（scheme://host[:port]）都
 * **同时**被 CSP `connect-src` 与 capability `http:default.allow` 覆盖（allow
 * 侧端口为 `*` 视为覆盖任意端口）。任一层缺失即 hard fail——从根上挡住"删
 * host 过门禁"这类把应用打挂的改动，也让日后改 servers.json 后忘记同步
 * allowlist 的疏漏在构建期暴露。
 *
 * 解密口径与 `serverRegistry.ts` 的 `_decode` 完全一致（XOR + base64），密钥
 * 与密文都从该源文件实时读取，不在本脚本另存副本。
 */
/** 服务器表覆盖检查在渠道跳过提示里的名字。 */
const SERVER_REGISTRY_CHECK_NAME = "check:structure server-registry-*";

interface OriginParts {
  scheme: string;
  host: string;
  /** 具体端口数字 / `*`（通配）/ `""`（未写端口，即协议默认端口）。 */
  port: string;
}

function parseOriginPattern(s: string): OriginParts | null {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/:]+)(?::(\*|\d+))?/i.exec(s.trim());
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), host: m[2].toLowerCase(), port: m[3] ?? "" };
}

/** allow 模式是否覆盖 required origin：scheme/host 相等，且端口为 `*` 或精确相等。 */
function originCovered(required: OriginParts, allowPatterns: OriginParts[]): boolean {
  return allowPatterns.some(
    (a) =>
      a.scheme === required.scheme &&
      a.host === required.host &&
      (a.port === "*" || a.port === required.port),
  );
}

function decodeServerRegistry(
  registrySource: string,
): Array<{ urls?: string[]; agentUrl?: string }> | null {
  const keyMatch = /const _K =\s*"([^"]*)";/.exec(registrySource);
  const blobMatch = /const _B =\s*\n?\s*"([^"]*)";/.exec(registrySource);
  if (!keyMatch || !blobMatch) return null;
  const key = keyMatch[1];
  const blob = blobMatch[1];
  try {
    const raw = Buffer.from(blob, "base64");
    const keyBuf = Buffer.from(key, "utf8");
    const out = Buffer.alloc(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw[i] ^ keyBuf[i % keyBuf.length];
    const parsed = JSON.parse(out.toString("utf8")) as Array<{
      urls?: string[];
      agentUrl?: string;
    }>;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 0.4.5 任务十九：本项只在 release 渠道硬校验。
 *
 * 原因：仓库提交的 `_B` 是 dev 服务器表（内网测试服务器），正式包在打包前由
 * `scripts/encrypt-servers.mjs` 改写成正式表；内部版故意沿用 dev 表，内网 host 由 gitignore
 * 的本地覆盖（tauri.dev.conf.json / capabilities/dev.json）放通。正式 CSP / capability
 * 不应也不会放通测试服务器，所以 dev / internal 渠道下本断言必然失败，并不代表配置有错。
 *
 * 渠道来自环境变量 `STABLEDGE_BUILD_CHANNEL`（常量见 scripts/release-channel.mjs）：
 *   - release：照常硬校验；配合 scripts/check-release-servers.mjs（断言表里只有正式服务器），
 *     由 `npm run check:release` 在 release.mjs step 6 与 beforeBuildCommand 中执行；
 *   - dev（含未设置）/ internal：不校验，但打印「已移交 release 阶段校验」，不静默跳过；
 *   - 非法值：hard fail，不回落 dev。
 * 这里不加任何 host 白名单，也不往正式 CSP / capability 里加内网地址。
 */
function checkServerRegistryAllowlisted(): void {
  let channel: string;
  try {
    channel = resolveBuildChannel(process.env);
  } catch (e) {
    report("build-channel-invalid", path.join(DESKTOP_ROOT, "package.json"), (e as Error).message);
    return;
  }
  if (channel !== BUILD_CHANNEL.RELEASE) {
    console.log(releaseHandoffNotice(SERVER_REGISTRY_CHECK_NAME, channel));
    return;
  }

  const registryPath = path.join(DESKTOP_ROOT, "src", "api", "auth", "serverRegistry.ts");
  const tauriConfPath = path.join(DESKTOP_ROOT, "src-tauri", "tauri.conf.json");
  const capPath = path.join(DESKTOP_ROOT, "src-tauri", "capabilities", "default.json");
  if (!fs.existsSync(registryPath) || !fs.existsSync(tauriConfPath) || !fs.existsSync(capPath)) {
    return;
  }

  const entries = decodeServerRegistry(fs.readFileSync(registryPath, "utf-8"));
  if (entries === null) {
    report(
      "server-registry-undecodable",
      registryPath,
      "无法解出加密服务器表（_K / _B 缺失或密文损坏）；该表是前端唯一的后端寻址来源，损坏会导致 autoRoute 无服务器可探测。请用 scripts/encrypt-servers.mjs 重新生成。",
    );
    return;
  }

  // 服务器表需要的全部 origin（去重）。
  const requiredRaw = new Set<string>();
  for (const entry of entries) {
    for (const u of entry.urls ?? []) requiredRaw.add(u);
    if (entry.agentUrl) requiredRaw.add(entry.agentUrl);
  }
  if (requiredRaw.size === 0) return;

  // CSP connect-src 模式集合。
  const conf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8")) as Record<string, unknown>;
  const cspRaw = (
    (conf.app as Record<string, unknown> | undefined)?.security as
      | Record<string, unknown>
      | undefined
  )?.csp;
  const connectPatterns: OriginParts[] = [];
  if (typeof cspRaw === "string") {
    for (const src of parseCsp(cspRaw).directives.get("connect-src") ?? []) {
      const p = parseOriginPattern(src);
      if (p) connectPatterns.push(p);
    }
  }

  // capability http:default.allow 模式集合。
  const cap = JSON.parse(fs.readFileSync(capPath, "utf-8")) as {
    permissions?: Array<string | { identifier?: string; allow?: Array<{ url?: string }> }>;
  };
  const capPatterns: OriginParts[] = [];
  for (const perm of cap.permissions ?? []) {
    if (typeof perm === "string" || perm.identifier !== "http:default") continue;
    for (const a of perm.allow ?? []) {
      if (typeof a.url !== "string") continue;
      const p = parseOriginPattern(a.url);
      if (p) capPatterns.push(p);
    }
  }

  for (const raw of requiredRaw) {
    const req = parseOriginPattern(raw);
    if (!req) continue;
    if (!originCovered(req, connectPatterns)) {
      report(
        "server-registry-csp-uncovered",
        tauriConfPath,
        `服务器表需要连接 "${raw}"，但 tauri.conf.json app.security.csp 的 connect-src 未覆盖该 origin；前端 autoRoute 会被 CSP 拦截。请在 connect-src 与 scripts/check-structure.ts 的 CSP_ALLOWLIST.connect-src 同步登记该 host（§3.2）。`,
      );
    }
    if (!originCovered(req, capPatterns)) {
      report(
        "server-registry-capability-uncovered",
        capPath,
        `服务器表需要连接 "${raw}"，但 capabilities/default.json 的 http:default.allow 未覆盖该 origin；Tauri HTTP 插件会拒绝该请求。请在 allow 与 scripts/check-structure.ts 的 CAPABILITY_HTTP_ALLOW_URL_ALLOWLIST 同步登记该 host（§3.1）。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 版本一致：package.json / Cargo.toml / tauri.conf.json / pyproject.toml / installer/Cargo.toml
// ────────────────────────────────────────────────────────────────────────────

/** 取 TOML 文本中 [package] 表下的 version；不存在时返回 undefined。 */
function readTomlPackageVersion(text: string): string | undefined {
  const header = /^\[package\]\s*$/m.exec(text);
  if (!header) return undefined;
  const rest = text.slice(header.index + header[0].length);
  const nextTable = /^\[/m.exec(rest);
  const body = nextTable ? rest.slice(0, nextTable.index) : rest;
  return /^version\s*=\s*"([^"]+)"/m.exec(body)?.[1];
}

function checkVersionConsistency(): void {
  const pkgPath = path.join(DESKTOP_ROOT, "package.json");
  const cargoPath = path.join(DESKTOP_ROOT, "src-tauri", "Cargo.toml");
  const tauriConfPath = path.join(DESKTOP_ROOT, "src-tauri", "tauri.conf.json");

  const pkgVersion = (JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: string })
    .version;
  const cargoText = fs.readFileSync(cargoPath, "utf-8");
  const cargoMatch = /^version\s*=\s*"([^"]+)"/m.exec(cargoText);
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8")) as {
    version?: string;
  };

  const versions = {
    "package.json": pkgVersion,
    "src-tauri/Cargo.toml": cargoMatch?.[1],
    "src-tauri/tauri.conf.json": tauriConf.version,
  };
  for (const [name, v] of Object.entries(versions)) {
    if (typeof v !== "string" || v.length === 0) {
      report("version-missing", path.join(DESKTOP_ROOT, name), `${name} 缺少 version 字段。`);
      return;
    }
  }
  const distinct = new Set(Object.values(versions));
  if (distinct.size > 1) {
    const lines = Object.entries(versions)
      .map(([k, v]) => `  ${k} = ${v}`)
      .join("\n");
    report(
      "version-mismatch",
      pkgPath,
      `package.json / Cargo.toml / tauri.conf.json 版本不一致：\n${lines}`,
    );
  }

  // pyproject.toml（若存在）声明项目版本时也纳入检查。
  const pyProjectPath = path.join(DESKTOP_ROOT, "python", "pyproject.toml");
  if (fs.existsSync(pyProjectPath)) {
    const text = fs.readFileSync(pyProjectPath, "utf-8");
    const m = /^version\s*=\s*"([^"]+)"/m.exec(text);
    if (m && m[1] !== pkgVersion) {
      report(
        "version-mismatch",
        pyProjectPath,
        `python/pyproject.toml 版本 ${m[1]} 与 package.json ${pkgVersion} 不一致。`,
      );
    }
  }

  // 终端客户端 crate 与 Me 配置也要和产品版本一致（Q-612）：从源码编 seme 时没有注入
  // STABLEDGE_APP_VERSION，显示的就是 tui/Cargo.toml 的版本；Me 包的版本取 tauri.me.conf.json。
  const tuiCargoPath = path.join(DESKTOP_ROOT, "tui", "Cargo.toml");
  if (fs.existsSync(tuiCargoPath)) {
    const tuiVersion = readTomlPackageVersion(fs.readFileSync(tuiCargoPath, "utf-8"));
    if (tuiVersion !== pkgVersion)
      report(
        "version-mismatch",
        tuiCargoPath,
        `tui/Cargo.toml 版本 ${tuiVersion} 与 package.json ${pkgVersion} 不一致。`,
      );
  }
  const meConfPath = path.join(DESKTOP_ROOT, "src-tauri", "tauri.me.conf.json");
  if (fs.existsSync(meConfPath)) {
    const meVersion = (JSON.parse(fs.readFileSync(meConfPath, "utf-8")) as { version?: string })
      .version;
    if (meVersion !== undefined && meVersion !== pkgVersion)
      report(
        "version-mismatch",
        meConfPath,
        `src-tauri/tauri.me.conf.json 版本 ${meVersion} 与 package.json ${pkgVersion} 不一致。`,
      );
  }

  // 安装器外壳 build.rs 按 CARGO_PKG_VERSION 读 version_content/<版本>.md，外壳版本落后会让升级页只剩兜底文案。
  const installerCargoPath = path.join(DESKTOP_ROOT, "installer", "Cargo.toml");
  if (fs.existsSync(installerCargoPath)) {
    const installerVersion = readTomlPackageVersion(fs.readFileSync(installerCargoPath, "utf-8"));
    if (installerVersion === undefined) {
      report(
        "version-missing",
        installerCargoPath,
        "installer/Cargo.toml 缺少 [package].version 字段。",
      );
    } else if (installerVersion !== pkgVersion) {
      report(
        "version-mismatch",
        installerCargoPath,
        `installer/Cargo.toml 版本 ${installerVersion} 与 package.json ${pkgVersion} 不一致。`,
      );
    }
  }

  // 纯终端宿主（stabledge-host）的 Windows 版本信息由 build_host.rs 生成：只许取
  // CARGO_PKG_VERSION（即上面核对过的 Cargo.toml 版本），不许另写死一个版本号。
  const hostBuildPath = path.join(DESKTOP_ROOT, "src-tauri", "build_host.rs");
  if (fs.existsSync(hostBuildPath)) {
    const issue = hostBuildVersionIssue(fs.readFileSync(hostBuildPath, "utf-8"));
    if (issue) report("version-hardcoded", hostBuildPath, issue);
  }
}

/** build_host.rs 的版本来源问题；没问题返回 null。注释里举例的版本号不算。 */
function hostBuildVersionIssue(text: string): string | null {
  const code = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  if (!/env::var\("CARGO_PKG_VERSION"\)|env!\("CARGO_PKG_VERSION"\)/.test(code)) {
    return "src-tauri/build_host.rs 没有按 CARGO_PKG_VERSION 取版本号。";
  }
  const literal = /"\d+\.\d+\.\d+[^"]*"/.exec(code);
  if (literal) {
    return `src-tauri/build_host.rs 写死了版本号 ${literal[0]}，应只用 CARGO_PKG_VERSION。`;
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// package.json scripts 占位 / 必备项
// ────────────────────────────────────────────────────────────────────────────

const REQUIRED_SCRIPTS = [
  "lint",
  "format:check",
  "typecheck",
  "test",
  "check:circular",
  "check:structure",
  "check:codegen",
  "check:release",
] as const;

function checkPackageScripts(): void {
  const pkgPath = path.join(DESKTOP_ROOT, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};
  for (const name of REQUIRED_SCRIPTS) {
    const cmd = scripts[name];
    if (typeof cmd !== "string" || cmd.length === 0) {
      report("script-missing", pkgPath, `package.json scripts.${name} 必须存在且为非空字符串。`);
      continue;
    }
    if (/NOT IMPLEMENTED/i.test(cmd)) {
      report(
        "script-placeholder",
        pkgPath,
        `package.json scripts.${name} 仍是 "NOT IMPLEMENTED" 占位，必须替换为真实命令（P8）。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// command-policy.json 三方一致（P8-5a）
// ────────────────────────────────────────────────────────────────────────────

interface CommandPolicy {
  $schemaNote?: string;
  rationale?: string;
  $callerNote?: string;
  commands: Array<{
    name: string;
    domain: string;
    status: "active" | "deprecated" | "debug";
    /** Q324：只允许应用界面（main / workspace-*）调用，须同时在 guard.rs 的 SURFACE_ONLY_COMMANDS 里。 */
    caller?: "surface";
    notes?: string;
  }>;
}

/** 注册命令：函数名 + 登记它的源文件（报错定位用）。 */
interface HandlerCommand {
  name: string;
  file: string;
}

const COMMAND_REGISTRY_DIR = path.join(DESKTOP_ROOT, "src-tauri", "src", "command_registry");
/** 主命令名表 `CMD` 所在文件；拆出的 `<X>_CMD` 表在同目录的 `*Commands.ts`。 */
const CMD_TABLE_FILE = path.join(DESKTOP_ROOT, "src", "platform", "commands.ts");

interface CmdTableEntry {
  value: string;
  file: string;
  table: string;
}

/** 行内 //... 与块注释 /*...*\/ 都剥掉，再按 `<mod>(::<sub>)*::<fn>,` 抓函数名。 */
function extractCommandPaths(body: string): string[] {
  // P7-4/5 物理拆分后命令路径可达 `commands::skills::sync::skill_sync_now`、
  // `commands::task_storage::runs::task_run_save` 等三段以上路径，
  // 旧版只匹配两段会把"最后一个 `::` 之前的段名"误判为函数名（"sync" / "projects"），
  // 因此用 `(?:::<seg>)*` 贪婪吸收中间段，最后一段才是 Tauri 命令函数名。
  const stripped = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const re = /(?:[A-Za-z0-9_]+::)+([A-Za-z0-9_]+)\s*,/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) out.push(m[1]);
  return out;
}

/**
 * 读取 IPC 命令注册清单（命令注册按领域拆在 `src-tauri/src/command_registry/`）。
 *
 * 结构（见 `command_registry/mod.rs` 模块文档）：`lib.rs` 唯一的
 * `.invoke_handler(...)` 调 `command_registry::handler()`；`handler()` 把各领域
 * `<领域>_commands!` 宏串成一条链，链尾 `finish_handler!` 展开为唯一一次
 * `tauri::generate_handler!`。这里沿链逐个找到领域宏定义、抽出命令路径。
 *
 * 结构本身也是门禁（`command-policy-handler-not-found`）：入口不唯一、
 * `generate_handler!` 不唯一、链上的宏找不到定义、领域文件没接进链、
 * 一个宏多处定义，都 hard fail——拆文件不能让命令绕过三方一致检查。
 */
function parseGenerateHandlerCommands(): HandlerCommand[] {
  const srcRoot = path.join(DESKTOP_ROOT, "src-tauri", "src");
  const libRsPath = path.join(srcRoot, "lib.rs");
  const modPath = path.join(COMMAND_REGISTRY_DIR, "mod.rs");
  const fail = (file: string, message: string): HandlerCommand[] => {
    report("command-policy-handler-not-found", file, `${message}P8-5a 三方一致检查无法执行。`);
    return [];
  };

  const libText = fs.readFileSync(libRsPath, "utf-8");
  const entries = libText.match(/\.invoke_handler\s*\(/g) ?? [];
  if (entries.length !== 1) {
    return fail(
      libRsPath,
      `lib.rs 必须恰好有一个 .invoke_handler(...) 入口，实际 ${entries.length} 个；`,
    );
  }
  if (!/\.invoke_handler\s*\([^;]*\bcommand_registry::handler\(\)/.test(libText)) {
    return fail(libRsPath, "lib.rs 的 .invoke_handler(...) 未使用 command_registry::handler()；");
  }
  if (!fs.existsSync(modPath)) return fail(modPath, "缺少 src-tauri/src/command_registry/mod.rs；");

  // 全宿主源码里 `generate_handler!` 只允许出现在 command_registry/mod.rs 一处
  // （codegen.rs 经 command_registry::specta_commands 复用同一条链，链尾是 `collect_commands!`）。
  const handlerSites = walkFiles(srcRoot, [".rs"]).flatMap((fp) => {
    const code = fs.readFileSync(fp, "utf-8").replace(/\/\/[^\n]*/g, "");
    return (code.match(/\bgenerate_handler!/g) ?? []).map(() => rel(fp));
  });
  if (handlerSites.length !== 1 || handlerSites[0] !== rel(modPath)) {
    return fail(
      modPath,
      `generate_handler! 必须只在 command_registry/mod.rs 出现一次，实际：${handlerSites.join(", ") || "无"}；`,
    );
  }

  const modText = fs.readFileSync(modPath, "utf-8").replace(/\/\/[^\n]*/g, "");
  const chainMatch =
    /fn\s+handler\s*\(\s*\)[^{]*\{\s*bind\(\s*([a-z0-9_]+)!\(\s*\[\s*\]([\s\S]*?)\)\s*\)\s*\}/.exec(
      modText,
    );
  if (!chainMatch) {
    return fail(modPath, "command_registry/mod.rs 中未找到 `handler()` 的领域宏链；");
  }
  const chain = [chainMatch[1], ...[...chainMatch[2].matchAll(/([a-z0-9_]+)!/g)].map((m) => m[1])];
  if (chain[chain.length - 1] !== "finish_handler") {
    return fail(modPath, "领域宏链必须以 finish_handler! 结尾；");
  }
  const domainMacros = chain.slice(0, -1);
  if (new Set(domainMacros).size !== domainMacros.length) {
    return fail(modPath, "领域宏链里有重复的领域宏；");
  }

  // 收集 command_registry/*.rs 里的全部领域宏定义。
  const definitions = new Map<string, { file: string; body: string }[]>();
  for (const fp of walkFiles(COMMAND_REGISTRY_DIR, [".rs"])) {
    const text = fs.readFileSync(fp, "utf-8");
    const defRe =
      /macro_rules!\s+([a-z0-9_]+_commands)\s*\{[\s\S]*?\$next!\(\[\$\(\$acc\)\*([\s\S]*?)\]\s*\$\(\$rest!\),\*\)/g;
    let m: RegExpExecArray | null;
    while ((m = defRe.exec(text)) !== null) {
      const list = definitions.get(m[1]) ?? [];
      list.push({ file: fp, body: m[2] });
      definitions.set(m[1], list);
    }
  }

  const out: HandlerCommand[] = [];
  for (const name of domainMacros) {
    const defs = definitions.get(name) ?? [];
    if (defs.length !== 1) {
      return fail(
        modPath,
        `领域宏 ${name}! 在 command_registry/ 下应恰好定义一次，实际 ${defs.length} 处；`,
      );
    }
    for (const cmd of extractCommandPaths(defs[0].body)) {
      out.push({ name: cmd, file: defs[0].file });
    }
  }
  for (const [name, defs] of definitions) {
    if (!domainMacros.includes(name)) {
      return fail(
        defs[0].file,
        `领域宏 ${name}! 已定义但没有接进 handler() 的宏链（其中的命令不会注册）；`,
      );
    }
  }
  return out;
}

/**
 * 前端命令名表：`commands.ts` 的 `CMD` 加上 `src/platform/*Commands.ts` 里拆出的 `<X>_CMD`
 * （口径见 `cmd-tables.mjs`）。不放宽：合起来每条命令恰好一次，缺失 / 孤儿照旧逐条报。
 */
function parseCmdTable(): CmdTableEntry[] {
  const platformDir = path.dirname(CMD_TABLE_FILE);
  const read = (file: string) => ({ file, text: fs.readFileSync(file, "utf-8") });
  const splits = fs
    .readdirSync(platformDir)
    .filter(isSplitTableFile)
    .map((name) => read(path.join(platformDir, name)));
  const tables = collectCmdTables(read(CMD_TABLE_FILE), splits);
  if (!tables.mainFound) {
    report(
      "command-policy-cmd-table-not-found",
      CMD_TABLE_FILE,
      "commands.ts 中未找到 `export const CMD = { ... } as const` 块。",
    );
  }
  return tables.entries;
}

function checkCommandPolicy(): void {
  // 评审修订（p8r3-final-regression）：command-policy.json 必须放在
  // capabilities/ 之外，否则 Tauri 2 build script 会把它当成 capability
  // 解析失败。脚本路径与 docs/工程化标准.md §3.1 同步引用 src-tauri/ 根。
  const policyPath = path.join(DESKTOP_ROOT, "src-tauri", "command-policy.json");
  if (!fs.existsSync(policyPath)) {
    // 评审修订（p8r4-policy-msg）：消息只能引用迁移后的真实路径
    // `src-tauri/command-policy.json`，并显式提醒不得放回 `capabilities/`，
    // 避免修复者按旧路径回填，触发 Tauri 2 build script "缺少 identifier" 失败。
    report(
      "command-policy-missing",
      policyPath,
      "缺失 src-tauri/command-policy.json（P8-5a 命令登记册）；不得放进 src-tauri/capabilities/（Tauri build 会把目录下任何 .json 当作 capability schema 解析）。CI 不接受继续以 core:default 默认授权满足 §3.1。",
    );
    return;
  }
  let policy: CommandPolicy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, "utf-8")) as CommandPolicy;
  } catch (e) {
    report(
      "command-policy-invalid",
      policyPath,
      `command-policy.json 解析失败：${(e as Error).message}`,
    );
    return;
  }
  if (!Array.isArray(policy.commands)) {
    report("command-policy-invalid", policyPath, "`commands` 必须是数组。");
    return;
  }

  const handlerEntries = parseGenerateHandlerCommands();
  const handlerCommands = handlerEntries.map((c) => c.name);
  const handlerFileOf = new Map(handlerEntries.map((c) => [c.name, c.file]));
  const cmdEntries = parseCmdTable();
  const cmdValues = cmdEntries.map((e) => e.value);
  const policyNames = new Set(policy.commands.map((c) => c.name));
  const handlerSet = new Set(handlerCommands);
  const cmdSet = new Set(cmdValues);

  // 评审修订（p8d2-policy-dups）：三方"单一真源"语义要求每侧自身不得重复。
  // 之前直接转 Set 会把 duplicate 静默吞掉，让"同名命令在 policy 中以不同
  // domain/status 重复登记"或"CMD 字典误抄两次"绕过门禁。这里逐侧 hard fail
  // 重复项，单独报错以便定位。
  const findDuplicates = (xs: ReadonlyArray<string>): string[] => {
    const seen = new Set<string>();
    const dups = new Set<string>();
    for (const x of xs) {
      if (seen.has(x)) dups.add(x);
      else seen.add(x);
    }
    return [...dups].sort();
  };

  const handlerDuplicates = findDuplicates(handlerCommands);
  for (const name of handlerDuplicates) {
    report(
      "command-policy-handler-duplicate",
      handlerFileOf.get(name) ?? COMMAND_REGISTRY_DIR,
      `命令 "${name}" 在命令注册表（command_registry/，合并为同一个 generate_handler!）中重复登记；同一命令只能注册一次。`,
    );
  }

  const policyNameList = policy.commands.map((c) => c.name);
  const policyDuplicates = findDuplicates(policyNameList);
  for (const name of policyDuplicates) {
    report(
      "command-policy-duplicate-entry",
      policyPath,
      `命令 "${name}" 在 command-policy.json 中出现多条登记；P8-5a 单一真源要求每命令仅登记一次（含 domain / status）。`,
    );
  }

  for (const { value, places } of findCmdDuplicates(cmdEntries)) {
    const where = places.map((p) => `${rel(p.file)}#${p.table}`).join("、");
    report(
      "command-policy-cmd-table-duplicate",
      places[0].file,
      `命令名表登记了重复字面量 "${value}"（${where}）；同一命令在 CMD 与拆出的 <X>_CMD 表里合计只能出现一次（§2.5）。`,
    );
  }

  // 1. handler ↔ policy
  for (const name of handlerCommands) {
    if (!policyNames.has(name)) {
      report(
        "command-policy-handler-not-registered",
        policyPath,
        `命令 "${name}" 在命令注册表（${rel(handlerFileOf.get(name) ?? COMMAND_REGISTRY_DIR)}）中注册，但未在 command-policy.json 登记。`,
      );
    }
  }
  for (const entry of policy.commands) {
    if (!handlerSet.has(entry.name)) {
      report(
        "command-policy-extra-entry",
        policyPath,
        `command-policy.json 登记了 "${entry.name}"，但命令注册表（command_registry/）中找不到对应命令。`,
      );
    }
    if (!["active", "deprecated", "debug"].includes(entry.status)) {
      report(
        "command-policy-invalid-status",
        policyPath,
        `命令 "${entry.name}" 的 status 必须是 active / deprecated / debug。`,
      );
    }
  }

  // 1b. policy 的 caller=surface 与 guard.rs 的 SURFACE_ONLY_COMMANDS（Q324）对已注册命令两边相等：
  // policy 标了而 guard 没有、guard 有且已注册（注册表或 policy）而 policy 没标，都报错；
  // guard 里未注册的名字只放行 command-surface.mjs 的 RESERVED_SURFACE_COMMANDS 预留名，其余按拼错报错。
  const guardPath = path.join(DESKTOP_ROOT, "src-tauri", "src", "plugin", "window", "guard.rs");
  const guardSource = fs.existsSync(guardPath) ? fs.readFileSync(guardPath, "utf-8") : "";
  for (const problem of evaluateSurfacePolicy(policy.commands, guardSource, handlerCommands)) {
    report(problem.rule, policyPath, problem.message);
  }

  // 2. handler ↔ CMD（active/deprecated 必须双向；debug 命令允许只在 handler 出现而不进 CMD 字典）。
  const debugNames = new Set(
    policy.commands.filter((c) => c.status === "debug").map((c) => c.name),
  );
  for (const name of handlerCommands) {
    if (debugNames.has(name)) continue;
    if (!cmdSet.has(name)) {
      report(
        "command-policy-cmd-table-missing",
        CMD_TABLE_FILE,
        `命令 "${name}" 在 generate_handler! 中注册，但 src/platform/commands.ts 的 CMD 字典和 src/platform/*Commands.ts 拆出的 <X>_CMD 表里都没有对应字面量。`,
      );
    }
  }
  for (const { value, file, table } of cmdEntries) {
    if (!handlerSet.has(value)) {
      report(
        "command-policy-cmd-orphan",
        file,
        `${table} 登记了 "${value}"，但命令注册表（command_registry/）中没有对应命令。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// SSE 事件常量 ↔ docs/events.md 双向校验（P7-7/PR3/D4）
// ────────────────────────────────────────────────────────────────────────────

/**
 * P7-7/PR3/D4：sidecar `python/app/api/agent/sse.py::SSE` 与
 * `docs/events.md §2.1.1` 是 SSE `type` 真源的两端，任意一端新增 / 删除 /
 * 改值都必须同步另一端，否则前端 / 宿主 / sidecar 的契约文档会与代码漂移。
 *
 * 校验路径：
 *
 * 1. 解析 sse.py 中 `class SSE:` 块下所有形如 `NAME: Final = "value"` 的
 *    成员，得到一组 `value` 字符串集合 `pyValues`；
 * 2. 解析 docs/events.md `#### 2.1.1` 段中所有内联代码 `\`<value>\``，得到
 *    `docValues`（剥除 `reason="aborted"` 这类带等号的变体说明）；
 * 3. `pyValues \ docValues` → "代码新增但未登记" → hard fail；
 * 4. `docValues \ pyValues` → "文档登记但代码缺失" → hard fail。
 *
 * 不在本规则范围：宿主 `commands/agent.rs` 透传宽 payload，事件 `type` 由
 * sidecar 输出，不在 Rust 侧定义；如果未来宿主补加事件类型再扩三端校验。
 */
function parseSseConstantsFromPython(filePath: string): Set<string> {
  const text = fs.readFileSync(filePath, "utf-8");
  const out = new Set<string>();
  // sse.py 整个文件中只有 `class SSE` 内部的 `NAME: Final = "..."` 常量
  // 才会以**缩进**开头；模块级 `REASON_ABORTED` 等不缩进，不会被误吃。
  // 这里直接全文扫描"行首至少 1 个空白 + UPPERCASE_NAME : Final = \"...\""。
  const re = /^[ \t]+[A-Z][A-Z0-9_]*\s*:\s*Final\s*=\s*"([^"\n]+)"/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.add(m[1]);
  return out;
}

function parseSseValuesFromDocs(filePath: string): Set<string> {
  const text = fs.readFileSync(filePath, "utf-8");
  // 锁定 `#### 2.1.1 ...` 到下一个**任意级别标题**（2~6 个 `#`）的 chunk。
  // 注意终止边界必须覆盖 `####` 等更深层级：events.md 里 SSE 真源段是
  // `#### 2.1.1`，其后紧跟同为 `####` 的姊妹小节（如 `#### 2.1.2 流式终态契约`）。
  // 若只在 `###`/`##` 处收尾，会把姊妹小节散文里反引号包裹的错误标记
  // （upstream_disconnect / stop_reason / tool_use 等）一并吞入，被误判成
  // “文档登记但 sse.py 缺失”的幻影事件（sse-source-missing-event）。
  const sectionMatch = /####\s+2\.1\.1[\s\S]*?(?=\n#{2,6}\s+|$)/.exec(text);
  if (!sectionMatch) return new Set();
  const section = sectionMatch[0];
  const out = new Set<string>();
  // 只从**项目符号块**中抽事件名，避免把章节散文里的 `agent_stream` /
  // `type` 等单词误当成事件值。一个 bullet 块由 `- ...` 起头，后续以
  // 至少 2 空格缩进的非空行被视作其延续，遇到空行 / 新 bullet / 非缩进段
  // 落则结束。这样既能拾取 "`plan_start` / `plan_done` /\n  `await_user_confirm`"
  // 这种续行写法，也不会误吃普通段落。
  const lines = section.split("\n");
  const blocks: string[] = [];
  let cur: string | null = null;
  for (const line of lines) {
    if (/^\s*-\s/.test(line)) {
      if (cur !== null) blocks.push(cur);
      cur = line;
      continue;
    }
    if (cur !== null && /^\s+\S/.test(line)) {
      cur += "\n" + line;
      continue;
    }
    if (cur !== null) {
      blocks.push(cur);
      cur = null;
    }
  }
  if (cur !== null) blocks.push(cur);
  const inlineRe = /`([a-z][a-z0-9_]*)`/g;
  for (const block of blocks) {
    let m: RegExpExecArray | null;
    inlineRe.lastIndex = 0;
    while ((m = inlineRe.exec(block)) !== null) out.add(m[1]);
  }
  return out;
}

function checkSseEventsConsistency(): void {
  const pyPath = path.join(DESKTOP_ROOT, "python", "app", "api", "agent", "sse.py");
  const docPath = path.join(DESKTOP_ROOT, "docs", "events.md");
  if (!fs.existsSync(pyPath)) {
    report("sse-source-missing", pyPath, "python/app/api/agent/sse.py 缺失，无法做 SSE 真源校验。");
    return;
  }
  if (!fs.existsSync(docPath)) {
    report("sse-docs-missing", docPath, "docs/events.md 缺失，无法做 SSE 真源校验。");
    return;
  }
  const pyValues = parseSseConstantsFromPython(pyPath);
  const docValues = parseSseValuesFromDocs(docPath);
  if (pyValues.size === 0) {
    report(
      "sse-source-parse-failed",
      pyPath,
      '未能从 sse.py 解析出 `class SSE` 中任何 `Final = "..."` 常量；P7-7/PR3/D4 真源校验依赖该结构。',
    );
    return;
  }
  if (docValues.size === 0) {
    report(
      "sse-docs-parse-failed",
      docPath,
      "未能从 events.md `### 2.1.1` 段中解析出任何反引号事件名；该段落必须存在并以 `\\`event_name\\`` 形式列出全部 SSE type 值。",
    );
    return;
  }
  for (const v of pyValues) {
    if (!docValues.has(v)) {
      report(
        "sse-doc-missing-event",
        docPath,
        `SSE 事件 "${v}" 在 sse.py 中已定义，但 docs/events.md §2.1.1 未登记；新增事件请在两侧同步（P7-7/PR3/D4）。`,
      );
    }
  }
  for (const v of docValues) {
    if (!pyValues.has(v)) {
      report(
        "sse-source-missing-event",
        pyPath,
        `SSE 事件 "${v}" 在 docs/events.md §2.1.1 中已登记，但 sse.py 中找不到对应 \`Final\` 常量；删除事件请在两侧同步（P7-7/PR3/D4）。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 大文件硬护栏（P7-7/PR-W2）：>=500 行文件 ↔ docs/loc-exceptions.json 双向校验
// ────────────────────────────────────────────────────────────────────────────

/**
 * P7-7 PR-W2：行数 hard gate。
 *
 * 输入：
 *   - `docs/loc-baseline.json`（PR-W1 自动生成；`tier === "hard"` 即仓内
 *     `>=500` 行的全部物理文件）。
 *   - `docs/loc-exceptions.json`（人手单点登记；schema 见 P7 §4.3.2/W2）。
 *
 * 校验：
 *   1. 每条 `tier === "hard"` 文件必须在例外清单登记，否则 hard fail
 *      （`loc-hard-not-listed`）。
 *   2. 例外清单内登记的路径必须当前确实 `>=500`，避免"已拆但忘记下线
 *      例外"导致清单膨胀（`loc-hard-stale`）。
 *   3. 例外条目 `category` 字段必须落入 P7 §4.3.2/W2 锁定的 7 类
 *      白名单（`loc-hard-bad-category`）。
 *
 * 不在本规则范围：
 *   - 非运行代码（测试文件 / 测试目录 / 生成文件，见 `isNonRuntimeSource`；
 *     Rust 内联 `#[cfg(test)] mod`，见 `locRuntimeLines`）仍按物理行数计入
 *     baseline，但硬护栏只看运行代码行数；纯非运行文件也不允许登记例外
 *     （`loc-exception-non-runtime`）；
 *   - 评估区（300-499 行）由 PR review 对照 baseline.md 走人工评估，
 *     脚本不 fail；
 *   - 行数刷新本身由 `npm run check:loc-baseline`（PR-W1）守护；
 *   - 例外清单 schema 之外的字段（reason / lines_at_registration）只做
 *     存在性提示性校验，不严格 hard fail。
 */
const LOC_EXCEPTION_CATEGORIES: ReadonlySet<string> = new Set([
  "registry",
  "generated",
  "single_visual",
  "single_tool",
  "static_gate",
  "prompt_collection",
  "tightly_coupled",
]);

const LOC_NON_RUNTIME_PATTERNS: readonly RegExp[] = [
  /(^|\/)(test|tests|__tests__)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)tests?(_[^/]*)?\.rs$/,
  /_tests?\.rs$/,
  /(^|\/)test_[^/]*\.py$/,
  /_test\.py$/,
  /(^|\/)conftest\.py$/,
  /(^|\/)generated_[^/]*$/,
];

function isNonRuntimeSource(relPath: string): boolean {
  return LOC_NON_RUNTIME_PATTERNS.some((re) => re.test(relPath));
}

/**
 * 物理行数扣除 Rust 顶层内联测试模块（`#[cfg(test)]` + `mod x {` … 列 0 的 `}`）。
 * 依赖 rustfmt 排版：顶层模块体缩进、闭合 `}` 位于列 0；识别不到闭合时不扣除。
 */
function locRuntimeLines(relPath: string, physicalLines: number): number {
  if (!relPath.endsWith(".rs")) return physicalLines;
  const lines = fs.readFileSync(path.join(DESKTOP_ROOT, relPath), "utf-8").split(/\r\n|\n|\r/);
  let testLines = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimEnd() !== "#[cfg(test)]") continue;
    let j = i + 1;
    while (j < lines.length && /^(#\[|\/\/)/.test(lines[j])) j++;
    if (!/^(pub(\([^)]*\))?\s+)?mod\s+\w+\s*\{\s*$/.test(lines[j] ?? "")) continue;
    let k = j + 1;
    while (k < lines.length && lines[k].trimEnd() !== "}") k++;
    if (k >= lines.length) continue;
    testLines += k - i + 1;
    i = k;
  }
  return physicalLines - testLines;
}

interface LocBaselineEntry {
  path: string;
  lines: number;
  tier: "hard" | "assess";
}

interface LocBaselineFile {
  thresholds?: { hardLimit?: number };
  entries?: LocBaselineEntry[];
}

interface LocExceptionEntry {
  path?: string;
  lines_at_registration?: number;
  category?: string;
  reason?: string;
}

interface LocExceptionFile {
  exceptions?: LocExceptionEntry[];
}

// §LOC 实时扫描区 ─────────────────────────────────────────────────────
// 下面 4 处常量 / 函数（LOC_SCAN_ROOTS / LOC_SKIP_DIRS / locCountLines /
// walkLocSource）与 `scripts/refresh-loc-baseline.mjs` 的 `SCAN_ROOTS` /
// `SKIP_DIRS` / `countLines` / `walk` 完全同口径，是平行实现。任一处变更
// 都要同步另一边（P7 §4.3.2/W2 锁值）。
//
// 后续债务（P7 二次评审 finding N7）：把这 4 处抽到
// `scripts/lib/loc-scan.{ts,mjs}` 共享模块，让 mjs 通过 import 复用 ts
// 真源（或反向），消除"靠注释做同步约束"的漂移温床。当前阶段不动以
// 控制本切片改动面，登记到 P11+ 工程化优化。
const LOC_HARD_LIMIT = 500;
const LOC_SCAN_ROOTS: {
  root: string;
  exts: readonly string[];
  excludes: readonly string[];
}[] = [
  {
    root: "src",
    exts: [".ts", ".tsx", ".js", ".jsx"],
    excludes: ["src/generated"],
  },
  {
    root: "src-tauri/src",
    exts: [".rs"],
    excludes: [],
  },
  {
    root: "python/app",
    exts: [".py"],
    excludes: ["python/app/ipc/generated_constants.py"],
  },
  // office-worker 随包分发、由宿主拉起，是运行时代码；probes 是一次性探针脚本。
  {
    root: "office-worker",
    exts: [".mjs"],
    excludes: ["office-worker/probes"],
  },
];

const LOC_SKIP_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  ".next",
  ".vite",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".venv",
  "venv",
]);

function locCountLines(filePath: string): number {
  // 与 refresh-loc-baseline.mjs 的 `countLines` 完全一致：识别 \n / \r\n / \r
  // 三种换行；文件不以换行结尾时末尾半行也算一行。这样 CRLF 仓 / LF 仓
  // 行数口径完全一致，不会产生 ±1 行虚假 `loc-baseline-out-of-date`。
  const text = fs.readFileSync(filePath, "utf-8");
  if (text.length === 0) return 0;
  let lines = 0;
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 0x0a) {
      lines += 1;
      i += 1;
      continue;
    }
    if (c === 0x0d) {
      lines += 1;
      i += text.charCodeAt(i + 1) === 0x0a ? 2 : 1;
      continue;
    }
    i += 1;
  }
  const last = text.charCodeAt(text.length - 1);
  if (last !== 0x0a && last !== 0x0d) lines += 1;
  return lines;
}

function* walkLocSource(
  root: string,
  exts: readonly string[],
  excludes: readonly string[],
): Generator<string> {
  const rootAbs = path.join(DESKTOP_ROOT, root);
  if (!fs.existsSync(rootAbs)) return;
  const stack: string[] = [rootAbs];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      const relPath = path.relative(DESKTOP_ROOT, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (LOC_SKIP_DIRS.has(entry.name)) continue;
        if (excludes.some((x) => relPath === x || relPath.startsWith(x + "/"))) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!exts.some((e) => entry.name.endsWith(e))) continue;
      if (excludes.some((x) => relPath === x)) continue;
      yield full;
    }
  }
}

function scanHardLimitFilesLive(): Map<string, number> {
  // 实时扫描 >=500 行文件，作为 baseline.json 的 trust-but-verify：
  // 即便 baseline 漂移、被人手编辑或忘了刷新，hard gate 也以仓内
  // 真实文件为准，不会被绕过（P7 深度评审 finding）。
  // codegen 产物（首行带生成器头标记）与 refresh-loc-baseline.mjs 同口径排除（Q401）。
  const result = new Map<string, number>();
  for (const scan of LOC_SCAN_ROOTS) {
    for (const fullPath of walkLocSource(scan.root, scan.exts, scan.excludes)) {
      if (isCodegenArtifact(fs.readFileSync(fullPath, "utf-8"))) continue;
      const lines = locCountLines(fullPath);
      if (lines >= LOC_HARD_LIMIT) {
        const rel = path.relative(DESKTOP_ROOT, fullPath).replace(/\\/g, "/");
        result.set(rel, lines);
      }
    }
  }
  return result;
}

function checkLocHardLimits(): void {
  const baselinePath = path.join(DESKTOP_ROOT, "docs", "loc-baseline.json");
  const exceptionsPath = path.join(DESKTOP_ROOT, "docs", "loc-exceptions.json");
  if (!fs.existsSync(baselinePath)) {
    report(
      "loc-baseline-missing",
      baselinePath,
      "docs/loc-baseline.json 缺失；先运行 `npm run loc:refresh`（PR-W1）。",
    );
    return;
  }
  if (!fs.existsSync(exceptionsPath)) {
    report(
      "loc-exceptions-missing",
      exceptionsPath,
      "docs/loc-exceptions.json 缺失；P7-7/PR-W2 大文件 hard gate 依赖该清单。",
    );
    return;
  }
  let baseline: LocBaselineFile;
  let exceptions: LocExceptionFile;
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, "utf-8")) as LocBaselineFile;
  } catch (e) {
    report("loc-baseline-invalid", baselinePath, `解析失败：${(e as Error).message}`);
    return;
  }
  try {
    exceptions = JSON.parse(fs.readFileSync(exceptionsPath, "utf-8")) as LocExceptionFile;
  } catch (e) {
    report("loc-exceptions-invalid", exceptionsPath, `解析失败：${(e as Error).message}`);
    return;
  }
  const hardEntries = (baseline.entries ?? []).filter((e) => e.tier === "hard");
  const baselineHardPaths = new Map<string, number>();
  for (const e of hardEntries) baselineHardPaths.set(e.path, e.lines);

  // 实时扫描兜底：避免 baseline.json 被忘记刷新 / 被手工编辑后出现 hard
  // gate 绕过（P7 深度评审 finding）。`hardPaths` 始终以工作树事实为准，
  // baseline 不一致时仅多 emit `loc-baseline-out-of-date` 提醒，不静默放行。
  const hardPaths = scanHardLimitFilesLive();
  for (const [p, lines] of hardPaths) {
    const baselineLines = baselineHardPaths.get(p);
    if (baselineLines === undefined) {
      report(
        "loc-baseline-out-of-date",
        baselinePath,
        `工作树 "${p}" 实测 ${lines} >= ${LOC_HARD_LIMIT}，但未出现在 docs/loc-baseline.json 的 hard 区；先 \`npm run loc:refresh\` 刷新基线再提交。`,
      );
    } else if (baselineLines !== lines) {
      report(
        "loc-baseline-out-of-date",
        baselinePath,
        `工作树 "${p}" 实测 ${lines} 行，与 docs/loc-baseline.json 登记的 ${baselineLines} 行不一致；先 \`npm run loc:refresh\` 刷新基线再提交。`,
      );
    }
  }
  for (const p of baselineHardPaths.keys()) {
    if (!hardPaths.has(p)) {
      report(
        "loc-baseline-out-of-date",
        baselinePath,
        `docs/loc-baseline.json 登记 "${p}" 在 hard 区，但工作树实测已 < ${LOC_HARD_LIMIT}；先 \`npm run loc:refresh\` 刷新基线再提交。`,
      );
    }
  }

  const exceptionList = exceptions.exceptions ?? [];
  const exceptionPaths = new Set<string>();
  for (const entry of exceptionList) {
    if (typeof entry.path !== "string" || entry.path.length === 0) {
      report(
        "loc-exception-bad-path",
        exceptionsPath,
        "loc-exceptions.json 中存在缺少 `path` 字段的条目。",
      );
      continue;
    }
    if (exceptionPaths.has(entry.path)) {
      report(
        "loc-exception-duplicate",
        exceptionsPath,
        `路径 "${entry.path}" 在 loc-exceptions.json 中重复登记；每条路径仅允许出现一次。`,
      );
      continue;
    }
    exceptionPaths.add(entry.path);
    if (isNonRuntimeSource(entry.path)) {
      report(
        "loc-exception-non-runtime",
        exceptionsPath,
        `"${entry.path}" 属于非运行代码（测试 / 生成文件），不受 500 行硬护栏约束；从清单移除。`,
      );
    }
    if (typeof entry.category !== "string" || !LOC_EXCEPTION_CATEGORIES.has(entry.category)) {
      report(
        "loc-hard-bad-category",
        exceptionsPath,
        `"${entry.path}" 的 category="${entry.category ?? "(missing)"}" 不在白名单（${[...LOC_EXCEPTION_CATEGORIES].join(" / ")}）；P7 §4.3.2/W2 锁值。`,
      );
    }
    if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
      report(
        "loc-hard-missing-reason",
        exceptionsPath,
        `"${entry.path}" 缺少非空 reason；新增例外必须写明拆分代价 / 下线条件。`,
      );
    }
  }

  const runtimeHardPaths = new Map<string, number>();
  for (const [p, lines] of hardPaths) {
    if (isNonRuntimeSource(p)) continue;
    const runtimeLines = locRuntimeLines(p, lines);
    if (runtimeLines >= LOC_HARD_LIMIT) runtimeHardPaths.set(p, runtimeLines);
  }
  for (const [p, lines] of runtimeHardPaths) {
    if (!exceptionPaths.has(p)) {
      report(
        "loc-hard-not-listed",
        path.join(DESKTOP_ROOT, p),
        `文件运行代码行数 ${lines} >= 500（不含测试 / 生成代码）但未在 docs/loc-exceptions.json 登记；先拆分降到 <500，或登记例外（category 来自 P7 §4.3.2/W2 白名单）。`,
      );
    }
  }
  for (const p of exceptionPaths) {
    if (!runtimeHardPaths.has(p)) {
      report(
        "loc-hard-stale",
        exceptionsPath,
        `路径 "${p}" 在 loc-exceptions.json 登记，但当前运行代码行数 < 500（已脱出硬护栏区）；从清单移除以保持单点真源。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// P10 Sunset 注释 ↔ docs/sunset-targets.md 双向校验（P7-7/PR-W4）
// ────────────────────────────────────────────────────────────────────────────

/**
 * P7-7 PR-W4：把 P7-6 PR3-D3 立的 `Sunset target: P10` 注释从散落各源码
 * 文件提升为单点真源（`docs/sunset-targets.md`）。
 *
 * 扫描范围：仓内 `python/app/` / `src/` / `src-tauri/src/` 下
 * `.py / .ts / .tsx / .rs` 文件；排除生成物（`src/generated/` 整目录、
 * `python/app/ipc/generated_constants.py`）。
 *
 * 校验：
 *   1. 源码出现 `Sunset target: P10` 的文件，相对路径必须在
 *      `docs/sunset-targets.md` 表格"路径"列登记一次（`sunset-source-not-listed`）。
 *   2. `sunset-targets.md` 表格列出的路径必须在源码扫描中命中至少一处
 *      marker，避免"清单膨胀但代码已清理"漂移（`sunset-doc-stale`）。
 *
 * 不在本规则范围：
 *   - `TODO(sunset@P10)` 之类的人读备忘不进入本校验（避免误吃讨论 / docs
 *     注释里的同名片段）；只 `Sunset target: P10` 大小写敏感字面量算 marker。
 *   - 文档侧排版 / 列字段顺序（type / 用途 / 下线条件）由 PR review 把关，
 *     脚本只关心"路径"列单点登记。
 */
const SUNSET_MARKER = "Sunset target: P10";
// 与 `scripts/refresh-loc-baseline.mjs` 的 `SCAN_ROOTS` 同口径：
// `.js / .jsx` 当前 src 下零文件但纳入扫描范围，保证未来引入 JS 配置 /
// 工具脚本时 sunset marker 也能命中（与 P7-7/PR-W4 双向校验一致）。
const SUNSET_SCAN_ROOTS: ReadonlyArray<{
  root: string;
  exts: readonly string[];
  excludes: readonly string[];
}> = [
  { root: "src", exts: [".ts", ".tsx", ".js", ".jsx"], excludes: ["src/generated"] },
  { root: "src-tauri/src", exts: [".rs"], excludes: [] },
  {
    root: "python/app",
    exts: [".py"],
    excludes: ["python/app/ipc/generated_constants.py"],
  },
];

const SUNSET_DOC_PATH_EXT_RE = /\.(py|ts|tsx|js|jsx|rs)$/;

function collectSunsetSources(): Set<string> {
  const out = new Set<string>();
  for (const scan of SUNSET_SCAN_ROOTS) {
    const absRoot = path.join(DESKTOP_ROOT, scan.root);
    const files = walkFiles(absRoot, [...scan.exts]);
    for (const fp of files) {
      const relFile = rel(fp);
      if (scan.excludes.some((x) => relFile === x || relFile.startsWith(x + "/"))) continue;
      const text = fs.readFileSync(fp, "utf-8");
      if (text.includes(SUNSET_MARKER)) out.add(relFile);
    }
  }
  return out;
}

function parseSunsetDocPaths(docText: string): Set<string> {
  const out = new Set<string>();
  // 匹配 markdown 表格行的第一列路径：以 `|` 起头、第一格是反引号包裹的路径。
  const re = /^\|\s*`([^`]+)`\s*\|/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(docText)) !== null) {
    const candidate = m[1].trim();
    // 启发式：路径含 `/` 且以已知扩展名结尾才登记，避免把 `<value>` 这类
    // 反引号说明片段误当成路径。
    if (!/\//.test(candidate)) continue;
    if (!SUNSET_DOC_PATH_EXT_RE.test(candidate)) continue;
    out.add(candidate);
  }
  return out;
}

function checkSunsetTargetsListed(): void {
  const docPath = path.join(DESKTOP_ROOT, "docs", "sunset-targets.md");
  if (!fs.existsSync(docPath)) {
    report(
      "sunset-doc-missing",
      docPath,
      "docs/sunset-targets.md 缺失；P7-7/PR-W4 要求 `Sunset target: P10` 注释统一登记到该清单。",
    );
    return;
  }
  const docText = fs.readFileSync(docPath, "utf-8");
  const docPaths = parseSunsetDocPaths(docText);
  if (docPaths.size === 0) {
    report(
      "sunset-doc-parse-failed",
      docPath,
      "docs/sunset-targets.md 未能解析出任何带反引号的源码路径行；表格『路径』列必须以反引号包裹相对路径。",
    );
    return;
  }
  const sourcePaths = collectSunsetSources();
  for (const p of sourcePaths) {
    if (!docPaths.has(p)) {
      report(
        "sunset-source-not-listed",
        path.join(DESKTOP_ROOT, p),
        `源码含 "${SUNSET_MARKER}" 注释但未在 docs/sunset-targets.md 登记；新增 sunset 必须同步表格（P7-7/PR-W4）。`,
      );
    }
  }
  for (const p of docPaths) {
    if (!sourcePaths.has(p)) {
      report(
        "sunset-doc-stale",
        docPath,
        `docs/sunset-targets.md 登记了 "${p}" 但源码扫不到 "${SUNSET_MARKER}" marker；解除 sunset 请删表格行（P7-7/PR-W4）。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 字体/颜色逃逸（前端字体与颜色规范.md §五 红线）
// ────────────────────────────────────────────────────────────────────────────

/**
 * 禁止字号逃逸与裸调色板文本色：
 *   - `text-[Npx]` / `leading-[Npx]`：绝对像素绕过显示设置的全局字号缩放，
 *     必须改用语义字号档（text-micro/caption/body/subtitle/title）。
 *   - 裸 `text-(gray|zinc|slate|neutral|stone)-NNN`：散落中性文本色 + 手写
 *     dark: 配对，必须改用语义类（text-fg / text-fg-secondary / -muted / -subtle）。
 *
 * 合法例外（不在本规则拦截范围）：数据驱动的内联 style={{ color }}（如
 * ImageFilePill / MessageBubble 按文件类型 / 角色着色），不写死调色板类名。
 * 详见 docs/前端字体与颜色规范.md。
 */
function checkTypographyEscapes(): void {
  const srcDir = path.join(DESKTOP_ROOT, "src");
  const files = walkFiles(srcDir, [".ts", ".tsx"]);
  const pxRe = /(?<![A-Za-z0-9_])(?:text|leading)-\[\d+px\]/g;
  const paletteRe = /(?<![A-Za-z0-9_])text-(?:gray|zinc|slate|neutral|stone)-\d{2,3}\b/g;
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    if (isTestFile(fileRel)) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    let m: RegExpExecArray | null;
    pxRe.lastIndex = 0;
    while ((m = pxRe.exec(text)) !== null) {
      report(
        "typography-size-px-literal",
        file,
        `"${m[0]}" 绝对像素字号绕过全局字号缩放；改用语义字号档（text-micro/caption/body/subtitle/title，见 docs/前端字体与颜色规范.md §二）。`,
        lineOf(text, m.index),
      );
    }
    paletteRe.lastIndex = 0;
    while ((m = paletteRe.exec(text)) !== null) {
      report(
        "typography-palette-text-color",
        file,
        `"${m[0]}" 裸调色板文本色（需手写 dark: 配对）；改用语义类 text-fg / text-fg-secondary / -muted / -subtle（见 docs/前端字体与颜色规范.md §三）。`,
        lineOf(text, m.index),
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 皮肤 token 棘轮（docs/皮肤常量化方案.md PR0）
// 调色板类、dark:、任意色值、任意像素、任意阴影、任意圆角只允许减少。例外见方案第六节。
// 阴影 / 圆角只认纯 var(--x) 与 CSS 关键字为已走 token，其余写死值都计入。
// ────────────────────────────────────────────────────────────────────────────

const THEME_TOKEN_BASELINE_REL = "docs/theme-token-baseline.json";

const THEME_TOKEN_RULES = [
  "theme-palette-class",
  "theme-dark-variant",
  "theme-arbitrary-color",
  "theme-arbitrary-px",
  "theme-arbitrary-shadow",
  "theme-arbitrary-radius",
] as const;

type ThemeTokenRule = (typeof THEME_TOKEN_RULES)[number];

/** 第六节：种类识别色、文档保真、角色插画。整文件跳过。 */
const THEME_TOKEN_EXEMPT_FILES: ReadonlySet<string> = new Set([
  "src/features/agent-team/roleAppearance.ts",
  "src/features/agent-team/studioTheme.ts",
  "src/features/flow/canvas/portColors.ts",
  "src/components/Chat/fileKindUtils.ts",
  "src/components/editor/browserIdentityConstants.ts",
  "src/components/Chat/modelSelectorBranding.tsx",
  "src/components/editor/terminalTheme.ts",
  // 0.4.6 主题 P2 补登（门禁只支持按文件豁免，以下各条理由见方案第六节）：
  // 流程图变量引用的类型识别色（文本 / 数字 / 布尔 / 对象 / 图片 / 视频等各一色，与 portColors 同类）；
  // 引用芯片的有效 / 失效底色和候选弹窗的当前行底色在同两个文件里，没有等值 token，一并豁免。
  "src/features/flow/canvas/variableRef/VariableRefInputBase.tsx",
  "src/features/flow/canvas/variableRef/VariableRefPopupBase.tsx",
  // 重命名输入框焦点环（brand-200 / 暗色 brand-500 30%）、保留按钮悬停绿底（green-50 / 暗色
  // green-500 10%）没有明暗都等值的语义 token，换现有 token 会改默认外观。
  "src/components/Layout/SidebarThreadItem.tsx",
  // 链接按钮悬停字色暗色用 brand-400，现有 fg-link 暗色是 #69a6ff，不等值。
  "src/components/Help/HelpPage.tsx",
]);

const THEME_PALETTE_RE =
  /(?<![A-Za-z0-9_-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|placeholder|accent|shadow|caret)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d{2,3})?(?:\/\d+)?\b/g;

/** `dark:` 后紧跟类名。`dark: boolean` 这类类型标注有空格，不计入。 */
const THEME_DARK_RE = /(?<![A-Za-z0-9_-])dark:(?=[^\s"'`])/g;

const THEME_ARBITRARY_VALUE_RE = /-\[([^[\]]*)\]/g;

const THEME_COLOR_IN_ARBITRARY_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/;

const THEME_PX_IN_ARBITRARY_RE = /(\d+(?:\.\d+)?)px/g;

const THEME_ARBITRARY_SHADOW_RE = /(?<![A-Za-z0-9_-])shadow-\[([^[\]]*)\]/g;

const THEME_ARBITRARY_RADIUS_RE =
  /(?<![A-Za-z0-9_-])rounded(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|es|ee))?-\[([^[\]]*)\]/g;

/** 已走 token 的任意值：纯 `var(--x)` 或 CSS 关键字（`rounded-[inherit]` 等）。 */
const THEME_TOKENIZED_ARBITRARY_RE =
  /^var\(--[A-Za-z0-9_-]+\)$|^(?:inherit|initial|unset|revert|none|0)$/;

interface ThemeTokenFileCounts {
  counts: Record<ThemeTokenRule, number>;
  firstLine: Record<ThemeTokenRule, number>;
}

function isThemeTokenExempt(fileRel: string): boolean {
  if (THEME_TOKEN_EXEMPT_FILES.has(fileRel)) return true;
  if (fileRel.startsWith("src/components/editor/office/")) return true;
  if (fileRel.startsWith("src/features/office-")) return true;
  return false;
}

function emptyThemeTokenCounts(): ThemeTokenFileCounts {
  return {
    counts: {
      "theme-palette-class": 0,
      "theme-dark-variant": 0,
      "theme-arbitrary-color": 0,
      "theme-arbitrary-px": 0,
      "theme-arbitrary-shadow": 0,
      "theme-arbitrary-radius": 0,
    },
    firstLine: {
      "theme-palette-class": 0,
      "theme-dark-variant": 0,
      "theme-arbitrary-color": 0,
      "theme-arbitrary-px": 0,
      "theme-arbitrary-shadow": 0,
      "theme-arbitrary-radius": 0,
    },
  };
}

function bumpThemeToken(
  hit: ThemeTokenFileCounts,
  rule: ThemeTokenRule,
  text: string,
  index: number,
): void {
  if (hit.counts[rule] === 0) hit.firstLine[rule] = lineOf(text, index);
  hit.counts[rule] += 1;
}

function scanThemeTokenFile(text: string): ThemeTokenFileCounts {
  const hit = emptyThemeTokenCounts();
  let m: RegExpExecArray | null;

  THEME_PALETTE_RE.lastIndex = 0;
  while ((m = THEME_PALETTE_RE.exec(text)) !== null) {
    bumpThemeToken(hit, "theme-palette-class", text, m.index);
  }

  THEME_DARK_RE.lastIndex = 0;
  while ((m = THEME_DARK_RE.exec(text)) !== null) {
    bumpThemeToken(hit, "theme-dark-variant", text, m.index);
  }

  THEME_ARBITRARY_VALUE_RE.lastIndex = 0;
  while ((m = THEME_ARBITRARY_VALUE_RE.exec(text)) !== null) {
    const body = m[1] ?? "";
    if (THEME_COLOR_IN_ARBITRARY_RE.test(body)) {
      bumpThemeToken(hit, "theme-arbitrary-color", text, m.index);
    }
    THEME_PX_IN_ARBITRARY_RE.lastIndex = 0;
    let px: RegExpExecArray | null;
    let pxHit = false;
    while ((px = THEME_PX_IN_ARBITRARY_RE.exec(body)) !== null) {
      if (Number(px[1]) >= 4) {
        pxHit = true;
        break;
      }
    }
    if (pxHit) bumpThemeToken(hit, "theme-arbitrary-px", text, m.index);
  }

  const shapeRules: ReadonlyArray<[RegExp, ThemeTokenRule]> = [
    [THEME_ARBITRARY_SHADOW_RE, "theme-arbitrary-shadow"],
    [THEME_ARBITRARY_RADIUS_RE, "theme-arbitrary-radius"],
  ];
  for (const [re, rule] of shapeRules) {
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      if (!THEME_TOKENIZED_ARBITRARY_RE.test(m[1] ?? "")) bumpThemeToken(hit, rule, text, m.index);
    }
  }

  return hit;
}

function scanThemeTokenEscapes(): Map<string, ThemeTokenFileCounts> {
  const out = new Map<string, ThemeTokenFileCounts>();
  const srcDir = path.join(DESKTOP_ROOT, "src");
  for (const file of walkFiles(srcDir, [".ts", ".tsx"])) {
    const fileRel = rel(file);
    if (fileRel.startsWith("src/generated/")) continue;
    if (isTestFile(fileRel)) continue;
    if (isThemeTokenExempt(fileRel)) continue;
    const text = stripComments(fs.readFileSync(file, "utf-8"));
    const hit = scanThemeTokenFile(text);
    if (THEME_TOKEN_RULES.some((rule) => hit.counts[rule] > 0)) out.set(fileRel, hit);
  }
  return out;
}

function themeTokenBaselinePayload(current: Map<string, ThemeTokenFileCounts>): {
  version: 1;
  note: string;
  files: Record<string, Partial<Record<ThemeTokenRule, number>>>;
} {
  const files: Record<string, Partial<Record<ThemeTokenRule, number>>> = {};
  for (const fileRel of [...current.keys()].sort()) {
    const hit = current.get(fileRel);
    if (!hit) continue;
    const entry: Partial<Record<ThemeTokenRule, number>> = {};
    for (const rule of THEME_TOKEN_RULES) {
      if (hit.counts[rule] > 0) entry[rule] = hit.counts[rule];
    }
    if (Object.keys(entry).length > 0) files[fileRel] = entry;
  }
  return {
    version: 1,
    note: "皮肤常量化棘轮基线，只允许减少。刷新：npm run theme:baseline。见 docs/皮肤常量化方案.md PR0。",
    files,
  };
}

function writeThemeTokenBaseline(): void {
  const payload = themeTokenBaselinePayload(scanThemeTokenEscapes());
  const fp = path.join(DESKTOP_ROOT, THEME_TOKEN_BASELINE_REL);
  fs.writeFileSync(fp, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
  console.log(
    `[theme:baseline] 写入 ${THEME_TOKEN_BASELINE_REL}（${Object.keys(payload.files).length} 个文件）。`,
  );
}

function checkThemeTokenEscapes(): void {
  const current = scanThemeTokenEscapes();
  const fp = path.join(DESKTOP_ROOT, THEME_TOKEN_BASELINE_REL);
  if (!fs.existsSync(fp)) {
    report(
      "theme-token-baseline-missing",
      fp,
      "缺少 docs/theme-token-baseline.json。运行 npm run theme:baseline 生成。",
    );
    return;
  }

  let parsed: { files?: Record<string, Partial<Record<ThemeTokenRule, number>>> };
  try {
    parsed = JSON.parse(fs.readFileSync(fp, "utf-8")) as {
      files?: Record<string, Partial<Record<ThemeTokenRule, number>>>;
    };
  } catch {
    report(
      "theme-token-baseline-missing",
      fp,
      "docs/theme-token-baseline.json 无法解析。运行 npm run theme:baseline 重新生成。",
    );
    return;
  }

  const baselineFiles = parsed.files ?? {};
  const fileRels = new Set<string>([...current.keys(), ...Object.keys(baselineFiles)]);
  for (const fileRel of fileRels) {
    const hit = current.get(fileRel);
    const base = baselineFiles[fileRel] ?? {};
    for (const rule of THEME_TOKEN_RULES) {
      const cur = hit?.counts[rule] ?? 0;
      const expected = base[rule] ?? 0;
      if (cur > expected) {
        report(
          rule,
          fileRel,
          `新增 ${cur - expected} 处（基线 ${expected}，当前 ${cur}）。皮肤常量化只允许减少，见 docs/皮肤常量化方案.md。`,
          hit?.firstLine[rule] ?? 0,
        );
      } else if (cur < expected) {
        report(
          "theme-token-baseline-out-of-date",
          fileRel,
          `${rule} 从 ${expected} 降到 ${cur}。同一 PR 运行 npm run theme:baseline 刷新基线。`,
        );
      }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 旧 Python 专用工具零残留（agent shell runtime 迁移；docs/工程化强制性要求 §七）
// ────────────────────────────────────────────────────────────────────────────

/**
 * agent 的通用执行能力已统一到 `shell_execute` + 内置 runtime（python/node/git）。
 * 旧的 Python 专用工具（`python_execute` / `python_execute_isolated` /
 * `pip_install`）及其聚合 / prompt 符号必须从业务源码、prompt、skill、测试中
 * 彻底下线，避免 agent 工具面与文档继续暴露已删能力。
 *
 * 扫描范围：前端 `src/`、宿主 `src-tauri/src/`、sidecar `python/app/`（含
 * prompt / skill / test）。命中即 hard fail；确需保留旧词的历史文档 / review
 * log 通过 `LEGACY_TOOL_RESIDUE_WHITELIST` 集中登记（plan §阶段8）。
 */
const LEGACY_TOOL_TOKENS: ReadonlyArray<string> = [
  "python_execute",
  "python_execute_isolated",
  "pip_install",
  "ALL_SANDBOX_TOOLS",
  "PYTHON_SANDBOX_TOOLS",
  "sandbox_rules",
];

const LEGACY_TOOL_RESIDUE_SCAN: ReadonlyArray<{
  root: string;
  exts: readonly string[];
}> = [
  { root: "src", exts: [".ts", ".tsx"] },
  { root: "src-tauri/src", exts: [".rs"] },
  { root: "python/app", exts: [".py", ".md"] },
];

/**
 * 允许保留旧词的文件（相对桌面端根）。仅限历史 review log / 迁移说明等
 * 非业务面文档；新增条目必须在 PR 中显式提交并说明原因。
 */
const LEGACY_TOOL_RESIDUE_WHITELIST: ReadonlySet<string> = new Set<string>([]);

function checkLegacyPythonToolResidue(): void {
  for (const scan of LEGACY_TOOL_RESIDUE_SCAN) {
    const absRoot = path.join(DESKTOP_ROOT, scan.root);
    const files = walkFiles(absRoot, [...scan.exts]);
    for (const fp of files) {
      const fileRel = rel(fp);
      if (LEGACY_TOOL_RESIDUE_WHITELIST.has(fileRel)) continue;
      const text = fs.readFileSync(fp, "utf-8");
      for (const token of LEGACY_TOOL_TOKENS) {
        let idx = text.indexOf(token);
        while (idx !== -1) {
          report(
            "legacy-python-tool-residue",
            fp,
            `检测到旧 Python 专用工具符号 "${token}"；agent 通用执行已统一到 shell_execute + 内置 runtime，请清理或迁移（plan §阶段8 / docs/工程化强制性要求 §七）。`,
            lineOf(text, idx),
          );
          idx = text.indexOf(token, idx + token.length);
        }
      }
    }
  }
}

/**
 * 鉴权门面单点消费（流式 401 根治的结构护栏）。
 *
 * 桌面 JWT 的唯一权威是 Rust Host。前端要守住两条不变量，而两条都不是靠"记得
 * 这样写"能守住的：
 *
 *   1. 发流前必须先确认宿主能签出一份满足最小 TTL 的凭据。绕过 `startAgentStream`
 *      直接 invoke `agent_send_message`，就把"流到一半 token 过期"重新变成可达
 *      状态——而它的表现是一次难以复现的 401，不是编译错误。
 *   2. 凭据类命令只能由 `hostCredentials.ts` 调。散落的调用点会各自缓存 token、
 *      各自决定何时续期，于是"前端以为自己的 token 还新鲜"这类分歧重新出现。
 *
 * 因此这里按 CMD 常量名做单点消费校验：命中即 hard fail。测试文件不在扫描范围
 * （它们本就要断言底层命令被如何调用）。
 */
const SOLE_COMMAND_CONSUMERS: ReadonlyArray<{
  command: string;
  consumer: string;
  reason: string;
}> = [
  {
    command: "AGENT_SEND_MESSAGE",
    consumer: "src/api/agent/startAgentStream.ts",
    reason: "所有 Agent 发流必须经 startAgentStream 门面，由它在建流前确认宿主凭据可用",
  },
  ...[
    "CREDENTIAL_SESSION_INSTALL",
    "CREDENTIAL_SESSION_REVOKE",
    "CREDENTIAL_SESSION_GET",
    "CREDENTIAL_COMPANY_SWITCH",
    "CREDENTIAL_TOKEN_ENSURE",
  ].map((command) => ({
    command,
    consumer: "src/api/auth/hostCredentials.ts",
    reason: "凭据命令只能经 hostCredentials 门面，避免多处各自缓存 token 与各自判定新鲜度",
  })),
];

function checkSoleCommandConsumers(): void {
  const files = walkFiles(path.join(DESKTOP_ROOT, "src"), [".ts", ".tsx"]);
  for (const fp of files) {
    const fileRel = rel(fp);
    if (fileRel.startsWith("src/generated/")) continue;
    // 常量字典本身要定义这些名字；测试要断言底层命令的调用形状。
    if (fileRel === "src/platform/commands.ts" || isTestFile(fileRel)) continue;
    const text = stripComments(fs.readFileSync(fp, "utf-8"));
    for (const entry of SOLE_COMMAND_CONSUMERS) {
      if (fileRel === entry.consumer) continue;
      const idx = text.indexOf(`CMD.${entry.command}`);
      if (idx === -1) continue;
      report(
        "command-facade-bypassed",
        fp,
        `使用了 CMD.${entry.command}，但该命令只允许由 "${entry.consumer}" 消费：${entry.reason}。`,
        lineOf(text, idx),
      );
    }
  }
}

/**
 * 整文件文本读取收口（超大文本文件恢复标签导致启动闪退 §12.2）。
 *
 * `CMD.FS_READ_TEXT` 会把整份文件带进 IPC，GB 级文件能把 WebView2 撑到 OOM。编辑器
 * store 读前已按 `FS_STAT` 分级、超限转占位；HtmlPreview 内联样式表前已按单个资源上限
 * stat 过滤。其他调用点只需要开头，必须改用 `CMD.FS_READ_TEXT_HEAD`。命中即 hard fail；
 * 测试文件不查（它们要断言底层命令的调用形状）。
 */
const WHOLE_TEXT_READ_COMMAND = "CMD.FS_READ_TEXT";
const WHOLE_TEXT_READ_ALLOWED: ReadonlySet<string> = new Set([
  "src/stores/editorFileActions.ts",
  "src/stores/editorFileLoad.ts",
  "src/stores/editorFileReload.ts",
  "src/components/editor/previews/HtmlPreview.tsx",
]);
/** `CMD.FS_READ_TEXT` 后面紧跟标识符字符（如 `_HEAD`）时是别的命令。 */
const WHOLE_TEXT_READ_RE = /\bCMD\.FS_READ_TEXT(?![A-Za-z0-9_])/g;

function checkWholeTextReadConsumers(): void {
  for (const fp of walkFiles(path.join(DESKTOP_ROOT, "src"), [".ts", ".tsx"])) {
    const fileRel = rel(fp);
    if (fileRel.startsWith("src/generated/") || fileRel === "src/platform/commands.ts") continue;
    if (isTestFile(fileRel) || WHOLE_TEXT_READ_ALLOWED.has(fileRel)) continue;
    const text = stripComments(fs.readFileSync(fp, "utf-8"));
    for (const match of text.matchAll(WHOLE_TEXT_READ_RE)) {
      report(
        "whole-text-read-restricted",
        fp,
        `${WHOLE_TEXT_READ_COMMAND} 只允许编辑器 store 与 HtmlPreview 使用（整读会把大文件带进 IPC）；只需要开头请改用 CMD.FS_READ_TEXT_HEAD 并传具名字节上限。`,
        lineOf(text, match.index ?? 0),
      );
    }
  }
}

function checkPluginProtocol(): void {
  const protocolRoot = path.join(DESKTOP_ROOT, "plugin", "protocol", "v1");
  const required = ["registry.json", "manifest.schema.json", "protocol.schema.json"];
  for (const name of required) {
    const file = path.join(protocolRoot, name);
    if (!fs.existsSync(file)) {
      report("plugin-protocol-missing", file, `缺失 Plugin Protocol v1 文件 ${name}。`);
      continue;
    }
    try {
      JSON.parse(fs.readFileSync(file, "utf-8"));
    } catch (error) {
      report("plugin-protocol-invalid", file, `${name} 不是合法 JSON：${String(error)}`);
    }
  }
  const registryPath = path.join(protocolRoot, "registry.json");
  if (fs.existsSync(registryPath)) {
    const registry = JSON.parse(fs.readFileSync(registryPath, "utf-8")) as {
      methods?: string[];
      events?: string[];
      errors?: string[];
    };
    for (const [kind, values] of Object.entries(registry)) {
      if (!Array.isArray(values)) continue;
      if (new Set(values).size !== values.length) {
        report("plugin-protocol-duplicate", registryPath, `${kind} 存在重复登记。`);
      }
    }
  }
  for (const file of walkFiles(path.join(DESKTOP_ROOT, "python", "app"), [".py"])) {
    const text = fs.readFileSync(file, "utf-8");
    if (text.includes("plugindata") || text.includes('join("plugin")')) {
      report(
        "plugin-private-path-leak",
        file,
        "Sidecar 禁止拼接 plugin/plugindata 物理目录；必须走 Security Gateway typed API。",
      );
    }
  }
  const pluginLocExceptions = new Set(
    (
      JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "docs", "loc-exceptions.json"), "utf-8"))
        .exceptions ?? []
    ).map((entry: { path: string }) => entry.path),
  );
  const pluginSoftLimitExceptions = new Set([
    "src-tauri/src/plugin/installer.rs",
    "src-tauri/src/plugin/process.rs",
  ]);
  for (const file of walkFiles(path.join(DESKTOP_ROOT, "src-tauri", "src", "plugin"), [".rs"])) {
    const relative = path.relative(DESKTOP_ROOT, file).split(path.sep).join("/");
    if (isNonRuntimeSource(relative)) continue;
    const lines = locRuntimeLines(relative, fs.readFileSync(file, "utf-8").split(/\r?\n/).length);
    if (
      lines > 350 &&
      !pluginLocExceptions.has(relative) &&
      !pluginSoftLimitExceptions.has(relative)
    ) {
      report(
        "plugin-rust-file-limit",
        file,
        `插件运行时文件运行代码 ${lines} 行（不含测试 / 生成代码），超过 350 行上限。`,
      );
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 对话页子代理与 Agent Team 的隔离
// ────────────────────────────────────────────────────────────────────────────

/**
 * 对话页子代理（subagent_tool）只能参考 Agent Team 的逻辑，不能耦合它的代码
 * （docs/mode/子代理状态与组合方案.md §1.1）。Team 反过来引用 delegate_* 是既有的共享层，
 * 不在此列；这里只拦反向：子代理侧代码导入 `app.agent.team`。
 */
const SUBAGENT_RUNTIME_SCAN: ReadonlyArray<{ dir: string; fileRe: RegExp }> = [
  { dir: "python/app/agent/subagent_runtime", fileRe: /\.py$/ },
  { dir: "python/app/tools", fileRe: /^delegate[\w]*\.py$/ },
];
const TEAM_IMPORT_RE =
  /^\s*(?:from\s+app\.agent\.team\b|import\s+app\.agent\.team\b|from\s+app\.agent\s+import\s+[^\n]*\bteam\b)/m;

function checkSubagentRuntimeTeamImport(): void {
  for (const scan of SUBAGENT_RUNTIME_SCAN) {
    const root = path.join(DESKTOP_ROOT, scan.dir);
    if (!fs.existsSync(root)) continue;
    for (const fp of walkFiles(root, [".py"])) {
      if (!scan.fileRe.test(path.basename(fp))) continue;
      const text = fs.readFileSync(fp, "utf-8");
      const match = TEAM_IMPORT_RE.exec(text);
      if (!match) continue;
      report(
        "subagent-runtime-team-import",
        fp,
        "对话页子代理代码不得导入 app.agent.team：只能参考 Agent Team 的逻辑，共用部分放在中立模块里（子代理状态与组合方案 §1.1）。",
        lineOf(text, match.index),
      );
    }
  }
}

/**
 * 反向的共享层（Team → delegate_*）只能用下面这份白名单里的符号（子代理状态与组合方案 §1.1）：
 * delegate_* 改动时只需对这些符号保持向后兼容；Team 要多用一个，得先在这里登记、
 * 并在设计文档的共享层清单里写明。整模块导入（`import app.tools.delegate`、
 * `from app.tools import delegate`）绕过逐符号核对，一律不允许。
 */
const TEAM_SHARED_DELEGATE_SYMBOLS: Readonly<Record<string, readonly string[]>> = {
  delegate: ["_resolve_subagent_vision"],
  delegate_cancel: ["SubagentCancelled", "await_subagent_task"],
  delegate_constants: [
    "SUBAGENT_CAPABILITY_OPERABLE",
    "SUBAGENT_CAPABILITY_READONLY",
    "SUBAGENT_CONVERSATION_KIND",
  ],
  delegate_contracts: [
    "SUBAGENT_THREAD_PREFIX",
    "_build_subagent_initial_state",
    "subagent_recursion_limit",
  ],
  delegate_stream: ["consume_subagent_events"],
};
const TEAM_DIR = "python/app/agent/team";
const TEAM_DELEGATE_FROM_RE =
  /^[ \t]*from\s+app\.tools\.(delegate\w*)\s+import\s+(\([^)]*\)|[^\n]*)/gm;
const TEAM_DELEGATE_MODULE_RE =
  /^[ \t]*(?:import\s+app\.tools\.delegate\w*|from\s+app\.tools\s+import\s+[^\n]*\bdelegate\w*)/gm;

/** 解析 `import a, b as c` / `import (a, b)` 里的原始符号名（去掉别名与注释）。 */
function importedNames(clause: string): string[] {
  return clause
    .replace(/[()]/g, "")
    .split(/\n/)
    .map((line) => line.replace(/#.*$/, ""))
    .join(",")
    .split(",")
    .map(
      (part) =>
        part
          .trim()
          .split(/\s+as\s+/)[0]
          ?.trim() ?? "",
    )
    .filter((name) => name.length > 0 && name !== "\\");
}

function checkTeamSharedDelegateWhitelist(): void {
  const root = path.join(DESKTOP_ROOT, TEAM_DIR);
  if (!fs.existsSync(root)) return;
  for (const fp of walkFiles(root, [".py"])) {
    const text = fs.readFileSync(fp, "utf-8");
    for (const match of text.matchAll(TEAM_DELEGATE_MODULE_RE)) {
      report(
        "team-shared-delegate-whitelist",
        fp,
        "Agent Team 不得整模块导入 delegate_*：只能按符号导入共享层白名单（子代理状态与组合方案 §1.1）。",
        lineOf(text, match.index ?? 0),
      );
    }
    for (const match of text.matchAll(TEAM_DELEGATE_FROM_RE)) {
      const moduleName = match[1] ?? "";
      const allowed = TEAM_SHARED_DELEGATE_SYMBOLS[moduleName] ?? [];
      const extra = importedNames(match[2] ?? "").filter((name) => !allowed.includes(name));
      if (extra.length === 0) continue;
      report(
        "team-shared-delegate-whitelist",
        fp,
        `Agent Team 引用了共享层白名单之外的 app.tools.${moduleName} 符号：${extra.join(", ")}。先在 check-structure 的 TEAM_SHARED_DELEGATE_SYMBOLS 与设计文档 §1.1 登记（子代理状态与组合方案 §1.1）。`,
        lineOf(text, match.index ?? 0),
      );
    }
  }
}

/**
 * 云端文本知识库逻辑层（python/app/knowledge）必须保持纯 Python：工具注册与确认
 * 留在 app/tools 与 app/agent，这一层不得依赖 langchain / langgraph，便于单测且
 * 不拖慢 sidecar 启动（云端文本知识库接入方案 §4.3）。
 */
const KNOWLEDGE_LOGIC_DIR = "python/app/knowledge";
const KNOWLEDGE_FRAMEWORK_IMPORT_RE = /^\s*(?:from|import)\s+(?:langchain|langgraph)\w*\b/m;

function checkKnowledgeFrameworkImport(): void {
  const root = path.join(DESKTOP_ROOT, KNOWLEDGE_LOGIC_DIR);
  if (!fs.existsSync(root)) return;
  for (const fp of walkFiles(root, [".py"])) {
    const text = fs.readFileSync(fp, "utf-8");
    const match = KNOWLEDGE_FRAMEWORK_IMPORT_RE.exec(text);
    if (!match) continue;
    report(
      "knowledge-framework-import",
      fp,
      "app/knowledge 是纯逻辑层，不得导入 langchain / langgraph；工具封装放到 app/tools/knowledge_tool.py。",
      lineOf(text, match.index),
    );
  }
}

/**
 * 去 LangGraph（对齐稿 047-no-langgraph §7.1）：图执行器换成 python/app/agent/runtime 的自研实现，
 * python/app 下（含测试、含函数体里的懒导入）不得再写 import langgraph，不设放行。
 * W9 删包时，测试里原先靠 pytest.importorskip("langgraph...") 做的差分已改成固定期望。
 */
const LANGGRAPH_SCAN_DIR = "python/app";
const LANGGRAPH_IMPORT_RE = /^[ \t]*(?:from|import)[ \t]+langgraph\b/gm;

function checkLanggraphImport(): void {
  const root = path.join(DESKTOP_ROOT, LANGGRAPH_SCAN_DIR);
  if (!fs.existsSync(root)) return;
  for (const fp of walkFiles(root, [".py"])) {
    const text = fs.readFileSync(fp, "utf-8");
    for (const match of text.matchAll(LANGGRAPH_IMPORT_RE)) {
      report(
        "no-langgraph-import",
        fp,
        "图执行器已换成 app.agent.runtime：构图用 runtime.builder.AgentGraphBuilder，跑图用 eventbus.graph_run，reducer 与哨兵用 runtime.reducers / runtime.constants，不要 import langgraph。",
        lineOf(text, match.index ?? 0),
      );
    }
  }
}

/**
 * 去 LangGraph 阶段3（对齐稿「阶段3-对齐稿」§7）：消息、工具、模型外壳、config 一律从 app.primitives import。
 * python/app 与 python/scripts 下（含测试、含函数体里的懒导入）不得再写 import langchain* / langsmith，
 * app/primitives/ 也不例外：实现在自研 _native，五个包已从依赖里删掉。
 */
const LANGCHAIN_SCAN_DIRS: readonly string[] = ["python/app", "python/scripts"];
const LANGCHAIN_IMPORT_RE = /^[ \t]*(?:from|import)[ \t]+(?:langchain\w*|langsmith)\b/gm;

function checkLangchainImport(): void {
  for (const dir of LANGCHAIN_SCAN_DIRS) {
    const root = path.join(DESKTOP_ROOT, dir);
    if (!fs.existsSync(root)) continue;
    for (const fp of walkFiles(root, [".py"])) {
      const text = fs.readFileSync(fp, "utf-8");
      for (const match of text.matchAll(LANGCHAIN_IMPORT_RE)) {
        report(
          "no-langchain-import",
          fp,
          "消息 / 工具 / 模型外壳 / config 从 app.primitives.{messages,tools,chat_model,outputs,config,function_calling} import，不要 import langchain* / langsmith。",
          lineOf(text, match.index ?? 0),
        );
      }
    }
  }
}

/**
 * 事件总线（阶段2 对齐稿 §7.4 / A7，规则 G2-1～G2-4）：图与工具的事件只走 app.agent.eventbus。
 * 扫 python/app 的生产代码；测试、conftest、仅测试用的 LC 事件转换器与差分夹具不扫。
 * 只看代码形态：先把注释和三引号字符串（docstring）换成等行数的空白再匹配，普通字符串保留（G2-2 / G2-4 要看字面量）。
 */
const EVENTBUS_SCAN_DIR = "python/app";
const EVENTBUS_SKIP_FILES: ReadonlySet<string> = new Set(["python/app/agent/eventbus/testing.py"]);
const EVENTBUS_SKIP_DIR = "python/app/agent/runtime/testing/";

interface EventbusRule {
  rule: string;
  pattern: RegExp;
  message: string;
  allowed?: ReadonlySet<string>;
}

const EVENTBUS_RULES: EventbusRule[] = [
  {
    rule: "eventbus-lc-event-api",
    pattern:
      /\b(?:adispatch_custom_event|dispatch_custom_event|astream_events|on_llm_new_token)\s*\(/g,
    message:
      "G2-1：LC 事件接口已由事件总线取代，发事件用 eventbus.scope.emit / dispatch，跑图用 eventbus.graph_run。",
  },
  {
    rule: "eventbus-parent-ids",
    pattern: /["']parent_ids["']|\.parent_ids\b/g,
    message: "G2-2：不要按 parent_ids 判子树；子树归属看 BusEvent 的位置字段（eventbus.events）。",
  },
  {
    rule: "eventbus-lc-callbacks",
    pattern:
      /\bvar_child_runnable_config\b|\b(?:Async)?(?:Base)?CallbackHandler\b|langchain_core\.tracers/g,
    message:
      "G2-3：不要再用 LC 回调 / config 上下文；运行上下文用 eventbus.run_context，事件出口用 eventbus.scope。",
  },
  {
    rule: "eventbus-raw-event-name",
    pattern:
      /\b(?:dispatch|emit_custom_event|dispatch_harness_event|_emit_compact_event)\(\s*["']/g,
    message:
      "G2-4：自定义事件名必须引用 app/agent/eventbus/names.py 的常量，不要在调用处写字符串字面量。",
  },
];

/** 注释与三引号字符串换成同样行数的空白，行号不变。 */
function maskPythonNonCode(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text.replace(/("""|''')[\s\S]*?\1/g, blank).replace(/#[^\n]*/g, blank);
}

function isEventbusScanned(relPath: string): boolean {
  const name = path.posix.basename(relPath);
  if (name.startsWith("test_") || name === "conftest.py") return false;
  return !EVENTBUS_SKIP_FILES.has(relPath) && !relPath.startsWith(EVENTBUS_SKIP_DIR);
}

function checkEventbusRules(): void {
  for (const fp of walkFiles(path.join(DESKTOP_ROOT, EVENTBUS_SCAN_DIR), [".py"])) {
    const relPath = rel(fp);
    if (!isEventbusScanned(relPath)) continue;
    const code = maskPythonNonCode(fs.readFileSync(fp, "utf-8"));
    for (const { rule, pattern, message, allowed } of EVENTBUS_RULES) {
      if (allowed?.has(relPath)) continue;
      for (const match of code.matchAll(pattern)) {
        report(rule, fp, message, lineOf(code, match.index ?? 0));
      }
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 主题图标（方案 2.10）：lucide-icons-only + icon-slot-* 双向对账
// ────────────────────────────────────────────────────────────────────────────

/**
 * 规则本体在 scripts/check-theme-icons.mjs（纯函数，有 node:test 用例）。lucide-icons-only 连测试一起查
 * （vi.mock / 动态 import 也不能直连）；图标位对账只看运行时源文件。
 */
function checkThemeIcons(): void {
  const files = walkFiles(path.join(DESKTOP_ROOT, "src"), [".ts", ".tsx"]).map((fp) => ({
    file: rel(fp),
    text: fs.readFileSync(fp, "utf-8"),
  }));
  const slotsText = fs.readFileSync(path.join(DESKTOP_ROOT, ICON_SLOTS_FILE), "utf-8");
  const runtimeFiles = files.filter((f) => !isTestPath(f.file));
  const found = [
    ...evaluateLucideImports(files),
    ...evaluateIconSlots({ slotsText, files: runtimeFiles }),
  ];
  for (const p of found) report(p.rule, path.join(DESKTOP_ROOT, p.file), p.message, p.line);
}

/** 宿主与 theme-shell 的 Cargo 配置不许把 panic 策略改成 abort（规则本体在 check-panic-strategy.mjs）。 */
function checkPanicStrategy(): void {
  for (const p of evaluatePanicStrategy(readPanicStrategyFiles(DESKTOP_ROOT))) {
    report(p.rule, path.join(DESKTOP_ROOT, p.file), p.message, p.line);
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 主入口
// ────────────────────────────────────────────────────────────────────────────

// P9-2：注册"按 rule 前缀分组"的子集 dispatch，让 `npm run check:version`
// 等专项 npm script 复用同一份 check 实现而不必重写。默认（无 --only）跑全量
// 与历史行为完全一致；--only=<prefix> 时仅跑命中前缀的检查函数，输出/退出码
// 也仅按 prefix 过滤后的 problems 子集决定。
//
// 边界纪律：
//   - dispatch 表的 key 是规则名前缀（与 report() 的 rule 字段、文件顶部注释
//     §1-7 标号对齐），新增规则时维护此处即可，不再需要重写 wrapper 脚本；
//   - 任一 --only 子集出错 → 仍以 exit 1 退出，与全量行为一致；
//   - 未识别的 prefix → 立即 hard fail（绝不静默全跑或静默 OK）。
const RULE_GROUPS = {
  version: [checkVersionConsistency],
  theme: [checkThemeTokenEscapes],
  // `npm run check:release` 调用：release 渠道下硬校验服务器表 ↔ CSP / capability。
  servers: [checkServerRegistryAllowlisted],
  icons: [checkThemeIcons],
  panic: [checkPanicStrategy],
} as const;

function parseOnly(argv: readonly string[]): keyof typeof RULE_GROUPS | null {
  for (const a of argv) {
    if (!a.startsWith("--only=")) continue;
    const v = a.slice("--only=".length);
    if (v in RULE_GROUPS) return v as keyof typeof RULE_GROUPS;
    console.error(
      `[check:structure] 未识别的 --only 值：${v}（已注册：${Object.keys(RULE_GROUPS).join(", ")}）。`,
    );
    process.exit(2);
  }
  return null;
}

function main(): void {
  if (process.argv.includes("--write-theme-baseline")) {
    writeThemeTokenBaseline();
    return;
  }

  const only = parseOnly(process.argv.slice(2));

  if (only) {
    for (const fn of RULE_GROUPS[only]) fn();
  } else {
    checkCrossProcessImports();
    checkLiteralFirstArg();
    checkStorageKeyLiteral();
    checkPersistNameLiteral();
    checkTauriConfigCsp();
    checkCapabilities();
    checkMeCapabilities();
    checkDevCapabilityTemplateWindows();
    checkServerRegistryAllowlisted();
    checkVersionConsistency();
    checkPackageScripts();
    checkCommandPolicy();
    checkSseEventsConsistency();
    checkLocHardLimits();
    checkSunsetTargetsListed();
    checkTypographyEscapes();
    checkThemeTokenEscapes();
    checkLegacyPythonToolResidue();
    checkSoleCommandConsumers();
    checkWholeTextReadConsumers();
    checkPluginProtocol();
    checkSubagentRuntimeTeamImport();
    checkTeamSharedDelegateWhitelist();
    checkKnowledgeFrameworkImport();
    checkLanggraphImport();
    checkLangchainImport();
    checkEventbusRules();
    checkThemeIcons();
    checkPanicStrategy();
  }

  const tag = only ? `check:${only}` : "check:structure";
  if (problems.length > 0) {
    console.error(`[${tag}] 发现以下违规：`);
    const sorted = [...problems].sort(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
    );
    for (const p of sorted) {
      console.error(`${p.file}:${p.line} [${p.rule}] ${p.message}`);
    }
    console.error(`[${tag}] 共 ${problems.length} 项违规。`);
    process.exit(1);
  }
  console.log(`[${tag}] OK`);
}

main();
