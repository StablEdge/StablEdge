import { describe, expect, it } from "vitest";
import type { AgentBrowserSettings } from "../../../../platform/agentBrowser";
import { selectAgentBrowserCopy } from "./agentBrowserCopy";

const BASE: AgentBrowserSettings = {
  loginMode: "auto",
  rememberedSites: 0,
  backend: "edge_cdp",
  engineName: "Microsoft Edge",
  cookieSyncSupported: true,
  systemEdgeImportSupported: true,
  isolatedIdentityPersistent: true,
  profileDir: "/u/agent-browser/edge-shared",
  activeSessions: 0,
};

describe("selectAgentBrowserCopy", () => {
  it("Windows 沿用原文案 key，行为不变", () => {
    const copy = selectAgentBrowserCopy(BASE, false);
    expect(copy.desc.key).toBe("browser.agent.desc");
    expect(copy.backend.key).toBe("browser.agent.backend.edgeCdp");
    expect(copy.modeDesc.auto.key).toBe("browser.agent.loginMode.auto.desc");
    expect(copy.modeDesc.ask.key).toBe("browser.agent.loginMode.ask.desc");
    expect(copy.modeDesc.off.key).toBe("browser.agent.loginMode.off.desc");
    expect(Object.values(copy.modeUnsupported).some(Boolean)).toBe(false);
  });

  it("macOS CDP：插值实际浏览器名，Cookie 同步未实现时标注 auto/ask 暂不支持", () => {
    const copy = selectAgentBrowserCopy(
      { ...BASE, engineName: "Google Chrome", cookieSyncSupported: false },
      true,
    );
    expect(copy.backend).toEqual({
      key: "browser.agent.backend.namedCdp",
      params: { engine: "Google Chrome" },
    });
    expect(copy.desc.params).toEqual({ engine: "Google Chrome" });
    expect(copy.modeDesc.auto.key).toBe("browser.agent.loginMode.auto.descMacUnsupported");
    expect(copy.modeDesc.ask.key).toBe("browser.agent.loginMode.ask.descMacUnsupported");
    expect(copy.modeUnsupported).toEqual({ auto: true, ask: true, off: false });
  });

  it("macOS CDP 未报产品名时用通用 Chromium 文案，ask 不提本机 Edge", () => {
    const copy = selectAgentBrowserCopy({ ...BASE, engineName: null }, true);
    expect(copy.backend.key).toBe("browser.agent.backend.chromiumCdp");
    expect(copy.desc.key).toBe("browser.agent.macDesc.chromium");
    expect(copy.modeDesc.ask.key).toBe("browser.agent.loginMode.ask.descMac");
  });

  it("macOS WebKit：共享写共用数据；独立身份不持久时换说明", () => {
    const copy = selectAgentBrowserCopy(
      {
        ...BASE,
        backend: "webkit_hidden",
        engineName: null,
        cookieSyncSupported: false,
        isolatedIdentityPersistent: false,
      },
      true,
    );
    expect(copy.backend.key).toBe("browser.agent.backend.webkitHidden");
    expect(copy.desc.key).toBe("browser.agent.macDesc.webkit");
    expect(copy.modeDesc.auto.key).toBe("browser.agent.loginMode.auto.descMacWebkit");
    expect(copy.modeDesc.off.key).toBe("browser.agent.loginMode.off.descEphemeral");
    expect(copy.modeUnsupported.auto).toBe(false);
  });

  it("未加载时 macOS 不显示「系统 Edge」描述", () => {
    expect(selectAgentBrowserCopy(null, true).desc.key).toBe("browser.agent.macDesc.generic");
    expect(selectAgentBrowserCopy(null, false).desc.key).toBe("browser.agent.desc");
  });
});
