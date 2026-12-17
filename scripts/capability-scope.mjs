/**
 * capability 作用域判定（check:structure 的 capability-windows-* / capability-webviews-* 规则）。
 *
 * 为什么按 webview 而不是按窗口授权：浏览器标签、读 Cookie / 清理数据的隐藏 WebView
 * 都经 `Window::add_child` 挂在 `main`（或工作区窗口）下，插件网页窗口的子 WebView
 * 挂在 `plugin-window-*` 下。tauri-utils 的 capability 规则是「windows 命中某窗口 →
 * 该窗口下所有 webview 都启用」，所以只要 `windows` 覆盖到这些父窗口，不可信网页就会
 * 拿到 dialog / shell / http 等插件权限。改用 `webviews` 只点名应用自有 webview
 * （顶层 WebviewWindow 的 webview label 等于窗口 label），子 WebView 天然不命中。
 *
 * 插件窗口壳页（`plugin-window-*`）单独一份最小授权（Q140，`plugin-window.json`），不得拿到
 * `core:default` / `core:event` 等——否则 iframe 外的壳页能监听全部宿主事件。
 *
 * 纯函数、无 IO，便于 `capability-scope.test.mjs` 直接覆盖。
 */

/** 工作区窗口 webview 白名单（与 src-tauri/capabilities/default.json、两份模板一致）。 */
export const APP_WEBVIEW_ALLOWLIST = Object.freeze(["main", "workspace-*"]);

/** 插件窗口壳页 webview 白名单（与 src-tauri/capabilities/plugin-window.json 一致）。 */
export const PLUGIN_WINDOW_WEBVIEW_ALLOWLIST = Object.freeze(["plugin-window-*"]);

export const DEFAULT_CAPABILITY_FILE = "default.json";
export const PLUGIN_WINDOW_CAPABILITY_FILE = "plugin-window.json";

/** 按文件锁定 `webviews`：登记在此的 capability 文件必须与对应白名单完全一致（顺序无关）。 */
export const CAPABILITY_WEBVIEW_ALLOWLIST = Object.freeze({
  [DEFAULT_CAPABILITY_FILE]: APP_WEBVIEW_ALLOWLIST,
  [PLUGIN_WINDOW_CAPABILITY_FILE]: PLUGIN_WINDOW_WEBVIEW_ALLOWLIST,
});

/** 插件窗口壳页 label 探针：`webviews` 命中即按插件窗口的权限规则审。 */
export const PLUGIN_WINDOW_PROBES = Object.freeze(["plugin-window-1-1"]);

/** 插件窗口不得持有的权限：`core:default` 本身，以及 event / window / webview 三个 core 域。 */
const PLUGIN_WINDOW_FORBIDDEN_CORE = /^core:(default|event|window|webview)(:|$)/;

/** 承载不可信子 WebView 的父窗口探针：`windows` 命中任一即拒。 */
export const PARENT_WINDOW_PROBES = Object.freeze(["main", "workspace-probe-1"]);

/** 不可信子 WebView 的 label 探针：`webviews` 命中任一即拒。 */
export const UNTRUSTED_WEBVIEW_PROBES = Object.freeze([
  "browser-tab-g1-probe",
  "browser-tab-g1-agent-probe",
  "browser-cookie-g1-probe",
  "browser-clear-g1-probe",
  "plugin-web-1-1",
]);

export const RULE_WEBVIEWS_MISSING = "capability-windows-missing";
export const RULE_WINDOWS_WILDCARD = "capability-windows-wildcard";
export const RULE_WEBVIEWS_UNTRUSTED = "capability-webviews-untrusted";
export const RULE_WEBVIEWS_FILE_MISMATCH = "capability-webviews-file-mismatch";
export const RULE_PLUGIN_WINDOW_CORE = "capability-plugin-window-core-permission";

const GLOB_META = /[*?[\]]/;
const REGEX_SPECIAL = /[.+^${}()|\\]/g;

/**
 * 把 Tauri capability 使用的 glob（`glob::Pattern`）保守地转成正则：`*` / `?` 按通配，
 * 出现字符类 `[` 时整体按「任意单字符」处理（宁可多拒，不可漏拒）。
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      out += ".";
      if (close !== -1) i = close;
    } else out += ch.replace(REGEX_SPECIAL, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

/**
 * @param {string} pattern
 * @param {readonly string[]} probes
 * @returns {boolean}
 */
function matchesAny(pattern, probes) {
  const re = globToRegExp(pattern);
  return probes.some((p) => re.test(p));
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isNonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string" && v);
}

/**
 * 判定单个 capability 的作用域。只许收紧：
 *   1. 必须带非空字符串数组 `webviews`（RULE_WEBVIEWS_MISSING）；
 *   2. `windows` 若存在，任何含 glob 元字符、或命中 `main` / 工作区窗口的条目都拒
 *      （RULE_WINDOWS_WILDCARD）——它们会把权限漏给挂在下面的不可信子 WebView；
 *   3. `webviews` 不得命中浏览器标签 / 隐藏 WebView / 插件网页子 WebView（RULE_WEBVIEWS_UNTRUSTED）。
 * @param {unknown} cap 已解析的 capability JSON
 * @returns {{ rule: string, message: string }[]}
 */
export function evaluateCapabilityScope(cap) {
  /** @type {{ rule: string, message: string }[]} */
  const problems = [];
  const obj = cap && typeof cap === "object" ? /** @type {Record<string, unknown>} */ (cap) : {};
  const { webviews, windows } = obj;
  if (!isNonEmptyStringArray(webviews)) {
    problems.push({
      rule: RULE_WEBVIEWS_MISSING,
      message: `capability 必须用非空字符串数组 \`webviews\` 点名应用自有 webview（白名单 ${JSON.stringify(APP_WEBVIEW_ALLOWLIST)}），不得只靠 \`windows\` 授权（§3.1）。`,
    });
  } else {
    for (const label of webviews) {
      if (matchesAny(label, UNTRUSTED_WEBVIEW_PROBES)) {
        problems.push({
          rule: RULE_WEBVIEWS_UNTRUSTED,
          message: `capability \`webviews\` 条目 "${label}" 会覆盖浏览器标签 / 隐藏 WebView / 插件网页子 WebView，不可信网页会拿到插件权限（§3.1）。`,
        });
      }
    }
  }
  if (windows !== undefined) {
    const list = Array.isArray(windows) ? windows : [windows];
    for (const entry of list) {
      const label = typeof entry === "string" ? entry : JSON.stringify(entry);
      if (
        typeof entry !== "string" ||
        GLOB_META.test(entry) ||
        matchesAny(entry, PARENT_WINDOW_PROBES)
      ) {
        problems.push({
          rule: RULE_WINDOWS_WILDCARD,
          message: `capability \`windows\` 条目 ${label} 会让该窗口下所有子 WebView（浏览器标签、插件网页）继承权限；改用 \`webviews\` 白名单（§3.1）。`,
        });
      }
    }
  }
  return problems;
}

/**
 * @param {unknown} perm capability `permissions` 的一项（字符串或 `{ identifier }`）
 * @returns {string | undefined}
 */
function permissionId(perm) {
  if (typeof perm === "string") return perm;
  if (perm && typeof perm === "object") {
    const id = /** @type {{ identifier?: unknown }} */ (perm).identifier;
    if (typeof id === "string") return id;
  }
  return undefined;
}

/**
 * 按文件名判定单个 capability：在 `evaluateCapabilityScope` 之上只加严——
 *   4. 登记在 `CAPABILITY_WEBVIEW_ALLOWLIST` 的文件，`webviews` 必须与白名单完全一致
 *      （RULE_WEBVIEWS_FILE_MISMATCH），防止 default.json 重新覆盖 `plugin-window-*`；
 *   5. `plugin-window.json`，以及任何 `webviews` 覆盖插件窗口壳页的 capability，不得含
 *      `core:default` / `core:event*` / `core:window*` / `core:webview*`（RULE_PLUGIN_WINDOW_CORE）。
 * @param {string} fileName capability 文件名（不含目录）
 * @param {unknown} cap 已解析的 capability JSON
 * @returns {{ rule: string, message: string }[]}
 */
export function evaluateCapabilityFile(fileName, cap) {
  const problems = evaluateCapabilityScope(cap);
  const obj = cap && typeof cap === "object" ? /** @type {Record<string, unknown>} */ (cap) : {};
  const expected = Object.hasOwn(CAPABILITY_WEBVIEW_ALLOWLIST, fileName)
    ? CAPABILITY_WEBVIEW_ALLOWLIST[
        /** @type {keyof typeof CAPABILITY_WEBVIEW_ALLOWLIST} */ (fileName)
      ]
    : undefined;
  if (expected && !sameWebviews(obj.webviews, expected)) {
    problems.push({
      rule: RULE_WEBVIEWS_FILE_MISMATCH,
      message: `${fileName} 的 \`webviews\` 必须正好是 ${JSON.stringify(expected)}（按文件锁定，§3.1 / Q140）。`,
    });
  }
  const coversPluginWindow =
    fileName === PLUGIN_WINDOW_CAPABILITY_FILE ||
    (isNonEmptyStringArray(obj.webviews) &&
      obj.webviews.some((label) => matchesAny(label, PLUGIN_WINDOW_PROBES)));
  if (coversPluginWindow && Array.isArray(obj.permissions)) {
    for (const perm of obj.permissions) {
      const id = permissionId(perm);
      if (id === undefined || !PLUGIN_WINDOW_FORBIDDEN_CORE.test(id)) continue;
      problems.push({
        rule: RULE_PLUGIN_WINDOW_CORE,
        message: `${fileName} 覆盖插件窗口壳页，不得授予 "${id}"（core:default / core:event / core:window / core:webview 会让壳页监听全部宿主事件或操控窗口；事件走 plugin_window_listen，Q140）。`,
      });
    }
  }
  return problems;
}

/**
 * 两份 capability 的 webviews 是否一致（顺序无关）。
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function sameWebviews(a, b) {
  const norm = (/** @type {unknown} */ v) =>
    JSON.stringify(Array.isArray(v) ? [...v].map(String).sort() : []);
  return norm(a) === norm(b);
}
