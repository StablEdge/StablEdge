// @ts-check
//
// P8-1 前端 lint 门禁。对应 docs/工程化落地标准.md：
// - §2.5：跨进程契约的命令名 / 事件名等首参禁止字面量；
// - §7.4：业务文件不得直引 @tauri-apps/api/core | event | plugin-dialog；
// - §10.1：lint = ESLint + @typescript-eslint + react-hooks；
// 与 P8-5 结构门禁（scripts/check-structure.ts）配合：本配置只覆盖
// 静态 import 与显式调用形态，动态 import / require / 模板拼接交给
// 结构门禁补位，避免 ESLint AST 规则因 TS 解析成本爆涨。

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";

const PLATFORM_INVOKE = "src/platform/invoke.ts";
const PLATFORM_LISTEN = "src/platform/listen.ts";
const PLATFORM_EMIT = "src/platform/emit.ts";
const PLATFORM_DIALOG = "src/platform/dialog.ts";
const PLATFORM_SHELL = "src/platform/shell.ts";

// 评审修订（p8r3-plugin-http）：`@tauri-apps/plugin-http` 是绕过浏览器
// CORS/CSP 的网络出口；当前 API 边界落在 `src/api/*`，由 `client.ts` 统一
// fetch 派发给 auth 域（`api/auth/AuthManager.ts` / `api/auth/serverRegistry.ts`）
// 与 `videoApi.ts`。这四个文件作为"显式登记的网络边界"白名单，禁止扩散到
// 其它业务文件。
//
// P6-4：`AuthManager.ts` / `serverRegistry.ts` 从扁平 `src/api/` 迁到
// `src/api/auth/`；只同步白名单路径，规则类型不放宽（HTTP platform 化
// 仍登记为后续观察项）。
//
// `auth/userBackend.ts`（企业认证 op 分发）新增登记：它必须同时读业务码与 HTTP
// 状态码才能分流 4506 / 4219 / 4220，而 `client.ts` 的 `requestWithRetry` 在
// `!resp.ok` 时就把响应体榨成一句话抛掉、且会对 401 自动重试（把"密码错误"当
// 成 token 过期）。因此这层无法经 apiClient 转发，按网络边界显式登记。
const API_HTTP_FILES = [
  "src/api/client.ts",
  "src/api/auth/AuthManager.ts",
  "src/api/auth/serverRegistry.ts",
  "src/api/auth/userBackend.ts",
  "src/api/storageClient.ts",
  "src/api/videoApi.ts",
  // Me 的静态更新策略：公开文件、不带鉴权头、要跟 GitHub 的 302，不能走 apiClient 的重试和刷新。
  "src/api/staticUpdatePolicy.ts",
];

/**
 * 限制业务文件直引跨进程能力包；platform 入口文件单独 override。
 * 注意：这里用 paths.name 完整匹配；动态 import 与 require 由 P8-5 处理。
 */
const RESTRICTED_TAURI_IMPORTS = {
  paths: [
    {
      name: "@tauri-apps/api/core",
      message:
        "禁止业务文件直引 @tauri-apps/api/core；统一经 src/platform/invoke.ts 收敛（§7.4）。",
    },
    {
      name: "@tauri-apps/api/event",
      message:
        "禁止业务文件直引 @tauri-apps/api/event；统一经 src/platform/listen.ts / emit.ts 收敛（§7.4）。",
    },
    {
      name: "@tauri-apps/plugin-dialog",
      message:
        "禁止业务文件直引 @tauri-apps/plugin-dialog；统一经 src/platform/dialog.ts 收敛（§7.4）。",
    },
    {
      name: "@tauri-apps/plugin-shell",
      message:
        "禁止业务文件直引 @tauri-apps/plugin-shell；统一经 src/platform/shell.ts 收敛（§7.4，capability 仅 shell:allow-open）。",
    },
    {
      name: "@tauri-apps/plugin-http",
      message:
        "禁止业务文件直引 @tauri-apps/plugin-http；仅允许在 src/api/ 下已登记的网络边界文件中使用，新增文件必须先扩白名单（§7.4）。",
    },
  ],
};

const RESTRICTED_FLOATING_UI_IMPORT = {
  name: "@floating-ui/react",
  message: "禁止在业务文件直引 @floating-ui/react；统一经 src/shared/ui/overlay/ primitive 使用。",
};

/** 主题图标（方案 2.10）：图标一律经包装层，主题才能按名字 / 图标位替换。 */
const RESTRICTED_LUCIDE_IMPORT = {
  name: "lucide-react",
  message: "禁止在业务文件直引 lucide-react；图标统一从 src/shared/ui/icons 导入（主题可替换）。",
};

const RESTRICTED_SOURCE_IMPORTS = {
  paths: [
    ...RESTRICTED_TAURI_IMPORTS.paths,
    RESTRICTED_FLOATING_UI_IMPORT,
    RESTRICTED_LUCIDE_IMPORT,
  ],
};

/**
 * 跨进程入口首参字面量护栏。命令名 / 事件名一律走常量字典。
 * 仅匹配字符串字面量，CMD.X / EVENT.HOST.X 等成员访问不受影响。
 */
const NO_LITERAL_FIRST_ARG = [
  {
    selector: "CallExpression[callee.name='invokeCommand'] > Literal:first-child",
    message: "invokeCommand 首参禁止字面量；改用 src/platform/commands.ts 的 CMD 常量（§2.5）。",
  },
  {
    selector: "CallExpression[callee.name='invokeCmd'] > Literal:first-child",
    message: "invokeCmd 首参禁止字面量；改用 src/platform/commands.ts 的 CMD 常量（§2.5）。",
  },
  {
    selector: "CallExpression[callee.name='listenHostEvent'] > Literal:first-child",
    message: "listenHostEvent 首参禁止字面量；改用 EVENT.HOST.* 常量（§2.5）。",
  },
  {
    selector: "CallExpression[callee.name='listenUiEvent'] > Literal:first-child",
    message: "listenUiEvent 首参禁止字面量；改用 EVENT.UI.* 常量（§2.5）。",
  },
  {
    selector: "CallExpression[callee.name='listenTauriEvent'] > Literal:first-child",
    message: "listenTauriEvent 首参禁止字面量；改用 TAURI_EVENT.* 常量（§2.5）。",
  },
  {
    selector: "CallExpression[callee.name='emitUiEvent'] > Literal:first-child",
    message: "emitUiEvent 首参禁止字面量；改用 EVENT.UI.* 常量（§2.5）。",
  },
];

/** M4：JSX 内禁止硬编码中文（用户可见 UI 应走 i18n）。 */
const NO_CJK_IN_JSX = [
  {
    selector: "JSXText[value=/[\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]/]",
    message: "JSX 文本禁止硬编码中文；请使用 useTranslation / t()（§3.3 零魔法值）。",
  },
  {
    selector: "JSXAttribute > Literal[value=/[\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]/]",
    message: "JSX 属性禁止硬编码中文；请使用 useTranslation / t()（§3.3 零魔法值）。",
  },
];

/**
 * 禁止正则 lookbehind `(?<=…)` / `(?<!…)`：macOS 12 自带 WebKit 15.x（Safari < 16.4）不支持，
 * Vite/esbuild 又无法降级（只会改成 `new RegExp("…")`），运行到就抛 SyntaxError；写在模块顶层会
 * 让整个首屏 JS 挂掉（灰屏）。测试文件与 src/test 目录豁免（可保留旧正则作为参考实现）。
 * 注意 flat config 中同一规则会被后出现的配置整体覆盖，所有 src 下的 no-restricted-syntax
 * 配置都必须展开它。
 */
const LOOKBEHIND_MESSAGE =
  "禁止正则 lookbehind (?<= / (?<!：macOS 12 自带 WebKit 15.x（Safari < 16.4）不支持，运行时抛 SyntaxError 导致灰屏；请改写为无 lookbehind 的等价实现。";
const LOOKBEHIND_RE = "/\\(\\?<[=!]/";
const NO_REGEX_LOOKBEHIND = [
  {
    selector: `Literal[regex.pattern=${LOOKBEHIND_RE}]`,
    message: LOOKBEHIND_MESSAGE,
  },
  ...["NewExpression", "CallExpression"].flatMap((kind) => [
    {
      selector: `${kind}[callee.name='RegExp'] > Literal.arguments:first-child[value=${LOOKBEHIND_RE}]`,
      message: LOOKBEHIND_MESSAGE,
    },
    {
      selector: `${kind}[callee.name='RegExp'] > TemplateLiteral.arguments:first-child > TemplateElement[value.raw=${LOOKBEHIND_RE}]`,
      message: LOOKBEHIND_MESSAGE,
    },
  ]),
];

export default tseslint.config(
  // 全局忽略：dist / 构建脚本生成物 / 第三方资源。
  {
    ignores: [
      "dist/**",
      "dist-tui/**",
      "node_modules/**",
      ".cargo-target-files-dialog/**",
      "target-agent-check/**",
      "installer/target/**",
      "installer/gen/**",
      "src-tauri/**",
      "python/**",
      "office-worker/**",
      "src/generated/**",
      "docs/**",
      "e2e/**",
      "scripts/codegen-sidecar.mjs",
      "scripts/encrypt-servers.mjs",
      "scripts/run-cargo.mjs",
      // 插件内随包分发的第三方压缩产物，不是本仓源码。
      "**/*.min.js",
    ],
  },

  // 插件包内 UI：跑在 iframe 沙箱里，宿主只注入 `stabledgePlugin`。
  {
    files: ["plugin/**/payload/ui/**/*.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2024,
        stabledgePlugin: "readonly",
      },
    },
  },

  // 安装器外壳界面：WebView2 里以普通 <script> 顺序加载（先 i18n.js 后 app.js），
  // 宿主经 withGlobalTauri 注入 window.__TAURI__；跨脚本共享的全局在各文件头用 /* global */ 声明。
  {
    files: ["installer/ui/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
    },
  },

  // 插件包内 worker：跑在 Node 沙箱里，走 stdio 协议。
  {
    files: ["plugin/**/payload/worker/**/*.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.es2024,
      },
    },
  },

  // 插件包自带的 vitest 用例：在 Node 下跑，但被测对象是 iframe 侧 UI，
  // 因此两套全局都要给（jsdom 环境下的 structuredClone / setTimeout 等）。
  {
    files: ["plugin/**/tests/**/*.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.es2024,
      },
    },
  },

  // 仓内脚本：默认 Node 环境，允许 console / process / fs.
  {
    files: ["scripts/**/*.{ts,mjs,js}"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },

  // npm 启动器（npm/launcher-core 与各形态的包，用户机器上的 Node ≥18 直接跑）：Node 环境，零依赖。
  {
    files: ["npm/**/*.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // 基础 JS / TS 推荐规则。
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // 安装器外壳界面（续）：纯 JS 脚本改用等价的核心 no-unused-vars，它识别 i18n.js 的
  // /* exported */ 声明，ts 版不识别。必须放在推荐集之后，否则会被推荐集覆盖。
  {
    files: ["installer/ui/**/*.js"],
    languageOptions: {
      sourceType: "script",
      parserOptions: { sourceType: "script" },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
      "no-unused-vars": "error",
    },
  },

  // 业务源码层：React Hooks + Refresh + 跨进程入口护栏。
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      // P8-1：仅启用 React Hooks 经典两规则。`eslint-plugin-react-hooks` 7.x
      // 还包含 React Compiler 系列实验规则（`set-state-in-effect` /
      // `refs` / `immutability` / `preserve-manual-memoization` /
      // `preserve-caught-error` 等），直接打开会要求 P6/P7 级前端重构，
      // 超出 P8 质量门禁范围，先按 §8 默认值留作后续切片输入。
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "no-restricted-imports": ["error", RESTRICTED_SOURCE_IMPORTS],
      "no-restricted-syntax": ["error", ...NO_LITERAL_FIRST_ARG, ...NO_REGEX_LOOKBEHIND],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "prefer-const": "error",
    },
  },

  // platform 入口豁免：跨进程能力收敛点是唯一允许直引 @tauri-apps/* 的位置。
  // P6-2a 起加入 PLATFORM_SHELL（src/platform/shell.ts），承接外部链接 / 路径
  // 打开（capability 仅 shell:allow-open）。
  {
    files: [PLATFORM_INVOKE, PLATFORM_LISTEN, PLATFORM_EMIT, PLATFORM_DIALOG, PLATFORM_SHELL],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [RESTRICTED_FLOATING_UI_IMPORT, RESTRICTED_LUCIDE_IMPORT],
        },
      ],
    },
  },

  // 网络边界豁免（评审修订 p8r3-plugin-http）：src/api/* 中显式登记的
  // 文件允许直引 `@tauri-apps/plugin-http`，承担"绕过浏览器 CORS/CSP"的
  // micro fetch 路径。仍受其它 no-restricted-imports 项约束（不会顺带豁免
  // core/event/plugin-dialog）。
  {
    files: API_HTTP_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...RESTRICTED_TAURI_IMPORTS.paths.filter((p) => p.name !== "@tauri-apps/plugin-http"),
            RESTRICTED_FLOATING_UI_IMPORT,
            RESTRICTED_LUCIDE_IMPORT,
          ],
        },
      ],
    },
  },

  // Floating UI 依赖边界：仅统一 overlay primitive 可直接访问第三方定位 API。
  {
    files: ["src/shared/ui/overlay/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...RESTRICTED_TAURI_IMPORTS.paths, RESTRICTED_LUCIDE_IMPORT] },
      ],
    },
  },

  // 图标包装层：唯一允许直引 lucide-react 的位置（登记表、包装组件、类型再导出）。
  {
    files: ["src/shared/ui/icons/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...RESTRICTED_TAURI_IMPORTS.paths, RESTRICTED_FLOATING_UI_IMPORT] },
      ],
    },
  },

  // 测试文件：允许 magic 字面量做锁值断言（§2.5 例外）。
  {
    files: ["src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },

  // 测试辅助目录（src/test 等）：豁免 lookbehind 禁令，其余 no-restricted-syntax 门禁保持。
  {
    files: [
      "src/**/test/**/*.{ts,tsx}",
      "src/**/tests/**/*.{ts,tsx}",
      "src/**/__tests__/**/*.{ts,tsx}",
    ],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...NO_LITERAL_FIRST_ARG],
    },
  },

  // M5+：已迁移目录启用 JSX 中文 error 门禁。
  {
    files: [
      "src/components/editor/**/*.{ts,tsx}",
      "src/components/Settings/**/*.{ts,tsx}",
      "src/features/flow/**/*.{ts,tsx}",
      "src/features/task/**/*.{ts,tsx}",
      "src/components/Auth/**/*.{ts,tsx}",
      "src/components/Onboarding/**/*.{ts,tsx}",
      "src/components/Chat/**/*.{ts,tsx}",
      "src/components/KnowledgeBase/**/*.{ts,tsx}",
      "src/components/Skills/**/*.{ts,tsx}",
      "src/pages/**/*.{ts,tsx}",
      "src/features/conversation-search/**/*.{ts,tsx}",
      "src/features/chat-workspace/**/*.{ts,tsx}",
      "src/features/usage-intro/**/*.{ts,tsx}",
      "src/features/announcements/**/*.{ts,tsx}",
      "src/features/help/**/*.{ts,tsx}",
      "src/features/diagnostics/**/*.{ts,tsx}",
      "src/features/knowledge-plugins/**/*.{ts,tsx}",
      "src/app/shell/AppShell.tsx",
      "src/app/shell/WindowShell.tsx",
      "src/i18n/**/*.{ts,tsx}",
    ],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...NO_LITERAL_FIRST_ARG,
        ...NO_CJK_IN_JSX,
        ...NO_REGEX_LOOKBEHIND,
      ],
    },
  },

  // 评审修订（review-6）：必须放在所有规则配置之后，关闭与 Prettier 冲突
  // 的格式类规则（indent / quotes / semi 等）。当前 js.configs.recommended
  // 与 typescript-eslint 推荐集本身不主动开这些，但 P6/P7 引入新插件（如
  // eslint-plugin-import / stylistic）时该兜底配置能避免双重治理。
  prettierConfig,
);
