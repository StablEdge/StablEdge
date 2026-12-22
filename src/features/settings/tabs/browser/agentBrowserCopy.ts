import type {
  AgentBrowserBackend,
  AgentBrowserLoginMode,
  AgentBrowserSettings,
} from "../../../../platform/agentBrowser";

/** 一条待翻译文案：i18n key + 插值参数。 */
export interface CopyRef {
  key: string;
  params?: Record<string, string>;
}

/** 设置页 agent 浏览器区块按「平台 + 实际引擎」选出的文案。 */
export interface AgentBrowserCopy {
  desc: CopyRef;
  backend: CopyRef;
  modeDesc: Record<AgentBrowserLoginMode, CopyRef>;
  /** 该档在当前引擎下不生效（UI 标注「暂不支持」，但保留用户已有选择）。 */
  modeUnsupported: Record<AgentBrowserLoginMode, boolean>;
}

/** 后端 → 文案 key。穷举宿主 `BackendKind`，新增后端时类型检查会强制补文案。 */
const BACKEND_LABEL_KEYS: Record<AgentBrowserBackend, string> = {
  edge_cdp: "browser.agent.backend.edgeCdp",
  webview2: "browser.agent.backend.webview2",
  webkit_hidden: "browser.agent.backend.webkitHidden",
};

const WINDOWS_MODE_DESC: Record<AgentBrowserLoginMode, CopyRef> = {
  auto: { key: "browser.agent.loginMode.auto.desc" },
  ask: { key: "browser.agent.loginMode.ask.desc" },
  off: { key: "browser.agent.loginMode.off.desc" },
};

const NONE_UNSUPPORTED: Record<AgentBrowserLoginMode, boolean> = {
  auto: false,
  ask: false,
  off: false,
};

/**
 * 选文案。
 *
 * - 非 macOS：沿用原有 key（Windows 只会启动 Edge，原文案准确），只有「不共享」在宿主报告
 *   独立身份不持久时才换说明（Windows 宿主恒报告持久，实际不会触发）。
 * - macOS（M3）：CDP 后端可能是 Chrome / Brave 等，显示宿主探测到的产品名；内置 WebKit
 *   写明是隐藏 WKWebView；Cookie 同步未实现时把「自动共享 / 询问」标注为暂不支持；
 *   「询问」不再提本机 Edge（宿主在 mac 上不提供该来源）。
 */
export function selectAgentBrowserCopy(
  settings: AgentBrowserSettings | null,
  isMac: boolean,
): AgentBrowserCopy {
  if (!settings) {
    return {
      desc: { key: isMac ? "browser.agent.macDesc.generic" : "browser.agent.desc" },
      backend: { key: "" },
      modeDesc: isMac ? macModeDesc("generic") : WINDOWS_MODE_DESC,
      modeUnsupported: NONE_UNSUPPORTED,
    };
  }

  const offDesc: CopyRef = settings.isolatedIdentityPersistent
    ? { key: "browser.agent.loginMode.off.desc" }
    : { key: "browser.agent.loginMode.off.descEphemeral" };

  if (!isMac) {
    return {
      desc: { key: "browser.agent.desc" },
      backend: { key: BACKEND_LABEL_KEYS[settings.backend] },
      modeDesc: { ...WINDOWS_MODE_DESC, off: offDesc },
      modeUnsupported: NONE_UNSUPPORTED,
    };
  }

  if (settings.backend === "edge_cdp") {
    const engine = settings.engineName?.trim();
    const backend: CopyRef = engine
      ? { key: "browser.agent.backend.namedCdp", params: { engine } }
      : { key: "browser.agent.backend.chromiumCdp" };
    const desc: CopyRef = engine
      ? { key: "browser.agent.macDesc.cdp", params: { engine } }
      : { key: "browser.agent.macDesc.chromium" };
    if (settings.cookieSyncSupported) {
      return {
        desc,
        backend,
        modeDesc: { ...macModeDesc("cdp"), off: offDesc },
        modeUnsupported: NONE_UNSUPPORTED,
      };
    }
    return {
      desc,
      backend,
      modeDesc: { ...macModeDesc("unsupported"), off: offDesc },
      modeUnsupported: { auto: true, ask: true, off: false },
    };
  }

  if (settings.backend === "webkit_hidden") {
    // 共用默认 data store：「自动共享」天然成立；「询问」没有可逐站选择的来源，
    // 宿主不会弹卡，效果等同自动共享。
    return {
      desc: { key: "browser.agent.macDesc.webkit" },
      backend: { key: BACKEND_LABEL_KEYS.webkit_hidden },
      modeDesc: { ...macModeDesc("webkit"), off: offDesc },
      modeUnsupported: { auto: false, ask: true, off: false },
    };
  }

  // webview2：只能经环境变量强制，复用内嵌标签，登录态本来就是同一份。
  return {
    desc: { key: "browser.agent.macDesc.generic" },
    backend: { key: BACKEND_LABEL_KEYS.webview2 },
    modeDesc: { ...macModeDesc("webkit"), off: offDesc },
    modeUnsupported: { auto: false, ask: true, off: false },
  };
}

type MacVariant = "generic" | "cdp" | "webkit" | "unsupported";

function macModeDesc(variant: MacVariant): Record<AgentBrowserLoginMode, CopyRef> {
  const ask: CopyRef =
    variant === "webkit"
      ? { key: "browser.agent.loginMode.ask.descMacWebkit" }
      : variant === "unsupported"
        ? { key: "browser.agent.loginMode.ask.descMacUnsupported" }
        : { key: "browser.agent.loginMode.ask.descMac" };
  const auto: CopyRef =
    variant === "webkit"
      ? { key: "browser.agent.loginMode.auto.descMacWebkit" }
      : variant === "unsupported"
        ? { key: "browser.agent.loginMode.auto.descMacUnsupported" }
        : { key: "browser.agent.loginMode.auto.desc" };
  return { auto, ask, off: { key: "browser.agent.loginMode.off.desc" } };
}
