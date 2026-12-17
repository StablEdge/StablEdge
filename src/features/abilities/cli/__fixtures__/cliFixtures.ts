/** CLI 前端测试共用的宿主返回样本。只给测试用，不进运行代码。 */
import type { CliAvailableTool, CliToolEntry } from "../../../../generated/commands";

/** 「超长无断点」样本的长度：远超一列卡片宽度能放下的等宽字符数。 */
export const LONG_UNBROKEN_LENGTH = 300;

/** 拼一个正好 `LONG_UNBROKEN_LENGTH` 个字符、没有空白的串：前缀 + 填充 + 后缀。 */
function unbroken(prefix: string, suffix: string): string {
  return `${prefix}${"x".repeat(LONG_UNBROKEN_LENGTH - prefix.length - suffix.length)}${suffix}`;
}

/** 照用户实测的 jq（WinGet 安装目录）拼的 300 字符 Windows 路径，中间没有空格。 */
export const LONG_UNBROKEN_PATH = unbroken(
  "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\jqlang.jq_Microsoft.Winget.Source_8wekyb3d8bbwe\\",
  "\\jq.exe",
);

/** 同样长度的 npx 调用命令（已装载总览展示）。 */
export const LONG_UNBROKEN_INVOCATION = unbroken("npx--yes--ignore-scripts@scope/", "@1.0.0");

/** 同样长度的 npx 包写法（CLI 页登记信息）。 */
export const LONG_UNBROKEN_NPX_SPEC = unbroken("@scope/", "@1.0.0");

export function cliTool(overrides: Partial<CliToolEntry> = {}): CliToolEntry {
  return {
    name: "gh",
    path: "C:\\Program Files\\GitHub CLI\\gh.exe",
    version: "gh version 2.60.0",
    summary: "GitHub 命令行",
    secretEnvNames: ["GH_TOKEN"],
    enabled: true,
    source: "scanned",
    status: "installed",
    lastCheckedAt: 1_730_000_000_000,
    npxSpec: null,
    npxIgnoreScripts: true,
    ...overrides,
  };
}

export function availableTool(overrides: Partial<CliAvailableTool> = {}): CliAvailableTool {
  return {
    name: "gh",
    summary: "GitHub 命令行",
    version: "gh version 2.60.0",
    path: "C:\\Program Files\\GitHub CLI\\gh.exe",
    secretEnvNames: ["GH_TOKEN"],
    invocation: "gh",
    ...overrides,
  };
}

/** npx 条目（W4a 契约 §2.1）：path 由宿主填成本机 npx，version 取 spec 里的版本。 */
export function npxTool(overrides: Partial<CliToolEntry> = {}): CliToolEntry {
  return cliTool({
    name: "mcp-inspector",
    path: "C:\\Program Files\\nodejs\\npx.cmd",
    version: "0.14.0",
    summary: "MCP 调试工具",
    secretEnvNames: [],
    source: "manual",
    status: "on_demand",
    npxSpec: "@modelcontextprotocol/inspector@0.14.0",
    npxIgnoreScripts: true,
    ...overrides,
  });
}

/** npx 条目在「已装载」里的样子：invocation 由宿主给出，前端原样展示。 */
export function npxAvailableTool(overrides: Partial<CliAvailableTool> = {}): CliAvailableTool {
  return availableTool({
    name: "mcp-inspector",
    summary: "MCP 调试工具",
    version: "0.14.0",
    path: "C:\\Program Files\\nodejs\\npx.cmd",
    secretEnvNames: [],
    invocation: "npx --yes --ignore-scripts @modelcontextprotocol/inspector@0.14.0",
    ...overrides,
  });
}
