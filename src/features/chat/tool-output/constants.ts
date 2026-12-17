/**
 * 工具结果展示层的常量。工具结果原文是写给模型的，这里登记的是前端据以识别、
 * 改写给用户看的固定片段；来源在 sidecar，值必须与之一致（见 `test_tool_output_display_parity.py`）。
 */

/** 工具执行失败回执的前缀：`Error running …`、`Error: …` 等（`app/agent/constants.py`）。 */
export const TOOL_ERROR_PREFIX = "Error";
/** cicd 网关错误的前缀（`app/tools/cicd_tool.py`）。 */
export const TOOL_GATEWAY_ERROR_PREFIX = "[error]";
/** 联网调研失败的前缀（`app/tools/web_research_tool.py`）。 */
export const WEB_RESEARCH_ERROR_PREFIXES: readonly string[] = [
  "fetch_page 失败",
  "web_search 失败",
];

/**
 * gate 拒绝码：工具被 gate 拦下、实际没执行时，回执以「码 + 冒号」开头。显式登记，不用正则。
 * - 原样作工具结果的：sidecar 调用层守门（`app/agent/nodes/tool_execution.py`）的拒绝文本，码来自
 *   `app/issues_gate/constants.py` 与宿主 exec-gate 回包（含查不清时 fail-closed 的 `ISSUE_GATE_*`）。
 * - 终端、浏览器写、密钥、授权类拒绝目前包在 `[error]` 等前缀之后才回给模型，列入做兜底。
 * 宿主真源 `src-tauri/src/issues/codes.rs`；两端一致见 `gateDeniedCodes.parity.test.ts`。
 */
export const GATE_DENIED_CODES: readonly string[] = [
  "ISSUE_EXEC_CAP_DENIED",
  "ISSUE_INDIRECT_EXEC_DENIED",
  "ISSUE_GATE_THREAD_UNKNOWN",
  "ISSUE_GATE_PARENT_MISSING",
  "ISSUE_GATE_CHAIN_INVALID",
  "ISSUE_GATE_LOOKUP_FAILED",
  "ISSUE_GATE_STORE_UNREADABLE",
  "ISSUE_GATE_STORE_BUSY",
  "ISSUE_TERMINAL_DENIED",
  "ISSUE_BROWSER_WRITE_DENIED",
  "ISSUE_SECRET_ENV_DENIED",
  "ISSUE_MANDATE_DENIED",
];
/** 拒绝码与说明之间的分隔符（宿主 `format!("{CODE}: …")`、sidecar `f"{CODE}: …"`）。 */
export const GATE_DENIED_CODE_SEPARATOR = ":";

/** 工具异常回执开头的 `Error running <工具>:`；状态标签已表示失败，正文去掉它。 */
export const TOOL_RUN_ERROR_LEAD = /^Error running [\w.-]+:\s*/;
/** 参数错误回执末尾写给模型的纠偏话术（`app/tools/tool_errors.py` 的 `ARGUMENT_ERROR_SUFFIX`）。 */
export const ARGUMENT_ERROR_SUFFIX = "请按工具参数定义改正后再调用；原样重试会得到同样的错误。";

/** memory 工具的固定回执（`app/tools/memory_tools.py`）。 */
export const MEMORY_SAVED_PREFIX = "Memory saved to ";
export const MEMORY_FORGOTTEN = "Memory forgotten.";
export const MEMORY_NOT_FOUND = "Memory entry not found.";

/**
 * 宿主带 `[CODE]` 标签的浏览器工具错误 → 工具卡上的界面文案 key（`chat` 命名空间）。
 * code 来源：`src-tauri/src/agent_browser/cookies/notes.rs`，以及 Linux 上找 Google Chrome / Chromium 的
 * `src-tauri/src/agent_browser/edge/chrome_locate.rs`；原文仍原样回给模型。
 */
export const TOOL_ERROR_CODE_KEYS: Readonly<Record<string, string>> = {
  LOGIN_EXTERNAL_NO_ISOLATED_BROWSER: "tool.output.browserExternalNoIsolated",
  LOGIN_EXTERNAL_SESSION_RESET: "tool.output.browserExternalSessionReset",
  AGENT_BROWSER_CHROME_NOT_INSTALLED: "tool.output.browserChromeNotInstalled",
  AGENT_BROWSER_CHROME_TOO_OLD: "tool.output.browserChromeTooOld",
  AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED: "tool.output.browserChromePackagingUnsupported",
  EDGE_UPDATE_PENDING: "tool.output.browserEdgeUpdatePending",
};

/** 结构化结果里约定的字段名。 */
export const RESULT_FIELD_ERROR = "error";
export const RESULT_FIELD_OK = "ok";
export const RESULT_FIELD_MESSAGE = "message";
export const RESULT_FIELD_CODE = "code";
export const RESULT_FIELD_NOTE = "note";
export const RESULT_FIELD_NAME = "name";
export const RESULT_FIELD_TITLE = "title";
export const RESULT_FIELD_TEXT = "text";
/** sleep 回执的原因与唤醒时刻（epoch 毫秒）（`app/tools/sleep_background.py`）。 */
export const RESULT_FIELD_REASON = "reason";
export const RESULT_FIELD_WAKE_AT_MS = "wake_at_ms";

/** 工具名与动作（含旧会话里的细粒度工具名）。 */
export const OUTPUT_TOOL_MEMORY = "memory";
export const OUTPUT_TOOL_MEMORY_APPEND = "memory_append";
export const OUTPUT_TOOL_MEMORY_UPDATE = "memory_update";
export const OUTPUT_TOOL_MEMORY_FORGET = "memory_forget";
export const OUTPUT_TOOL_SEARCH = "tool_search";
export const OUTPUT_TOOL_CLI_INSTALL = "cli_install";
export const OUTPUT_TOOL_SLEEP = "sleep";
export const OUTPUT_ACTION_UPDATE = "update";

/** 摘要里记忆标题 / 正文的最大显示长度。 */
export const MEMORY_TITLE_MAX_CHARS = 40;
/** 摘要里最多列出的工具名个数。 */
export const TOOL_SEARCH_NAMES_MAX = 5;
/** 列表分隔符。 */
export const SUMMARY_LIST_SEPARATOR = ", ";

/** cli_install 失败文本里「可能没装完」的标记行开头（`app/tools/cli_install.py` 的 `PARTIAL_INSTALL_HINT_LINE`）。 */
export const CLI_PARTIAL_INSTALL_HINT_MARKER = "partial_install_hint: true";
/** 命中标记时追加的提示（chat 命名空间，与安装审批卡共用文案）。 */
export const I18N_CLI_CANCELLED_HINT = "abilityInstall.cancelledHint.cli";
