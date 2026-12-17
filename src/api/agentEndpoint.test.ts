import { describe, expect, it } from "vitest";
import { deriveAgentBaseUrl, normalizeAgentPath } from "./agentEndpoint";

describe("deriveAgentBaseUrl", () => {
  it("服务器表配了 agentUrl 就用它，去掉尾斜杠", () => {
    expect(deriveAgentBaseUrl("https://agent.example/", "http://10.0.0.1:8001")).toBe(
      "https://agent.example",
    );
  });

  it("没配时：origin 带端口换成 5014，不带端口同源不换", () => {
    expect(deriveAgentBaseUrl("", "http://10.0.0.1:8001/")).toBe("http://10.0.0.1:5014");
    expect(deriveAgentBaseUrl(null, "https://stabledge.com/")).toBe("https://stabledge.com");
  });

  it("没配也没有 origin 时返回空串", () => {
    expect(deriveAgentBaseUrl(undefined, "")).toBe("");
  });
});

describe("normalizeAgentPath", () => {
  const DESKTOP_PATH = "/api/v1/desktop/models";

  it("公网入口走 nginx 前缀，原样保留", () => {
    expect(normalizeAgentPath("https://stabledge.com", DESKTOP_PATH)).toBe(DESKTOP_PATH);
  });

  it("直连服务换成 desktop-agent 前缀；其它路径和非法地址按直连处理", () => {
    expect(normalizeAgentPath("http://10.0.0.1:5014", DESKTOP_PATH)).toBe(
      "/api/v1/desktop-agent/models",
    );
    expect(normalizeAgentPath("http://10.0.0.1:5014", "/api/v1/images")).toBe("/api/v1/images");
    expect(normalizeAgentPath("not a url", DESKTOP_PATH)).toBe("/api/v1/desktop-agent/models");
  });
});
