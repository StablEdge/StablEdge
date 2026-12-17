import { describe, expect, it } from "vitest";
import { CommandError } from "../../platform/invoke";
import { channelErrorKey, channelErrorMessage } from "./channelErrors";
import { isValidProxyUrl, PROXY_URL_MAX_CHARS, proxyUrlForConfig } from "./channelProxy";
import { CHANNEL_CATALOG } from "./channelCatalog";

describe("channel proxy url", () => {
  it("treats empty as following the system proxy", () => {
    expect(isValidProxyUrl("")).toBe(true);
    expect(isValidProxyUrl("   ")).toBe(true);
    expect(proxyUrlForConfig("  ")).toBeNull();
    expect(proxyUrlForConfig(" http://127.0.0.1:7890 ")).toBe("http://127.0.0.1:7890");
  });

  it("accepts the same schemes as the host", () => {
    for (const ok of [
      "http://127.0.0.1:7890",
      "https://p.example.com:8443",
      "socks5://127.0.0.1:1080",
    ]) {
      expect(isValidProxyUrl(ok)).toBe(true);
    }
  });

  it("rejects credentials, other schemes and garbage", () => {
    for (const bad of [
      "http://user:pass@127.0.0.1:7890",
      "socks5://user@127.0.0.1:1080",
      "ftp://127.0.0.1:21",
      "127.0.0.1:7890",
      "not a url",
      `http://${"a".repeat(PROXY_URL_MAX_CHARS)}.example.com`,
    ]) {
      expect(isValidProxyUrl(bad)).toBe(false);
    }
  });

  it("only offers the proxy field on channels that need it", () => {
    const withProxy = CHANNEL_CATALOG.filter((entry) => entry.proxyField).map(
      (entry) => entry.kind,
    );
    expect(withProxy).toContain("discord");
    expect(withProxy).toContain("slack");
    // Telegram 连接器还不读 proxy_url，给了输入框也不生效。
    expect(withProxy).not.toContain("telegram");
    expect([...withProxy].sort()).toEqual(["discord", "slack"]);
  });
});

describe("channel error codes", () => {
  it("maps known codes to readable keys and leaves unknown ones alone", () => {
    expect(channelErrorKey("CHANNEL_PROVIDER_AUTH_FAILED")).toBe("channel.errors.authFailed");
    expect(channelErrorKey("CHANNEL_PROVIDER_NETWORK_UNREACHABLE")).toBe(
      "channel.errors.networkUnreachable",
    );
    expect(channelErrorKey("CHANNEL_PROVIDER_INTENT_MISSING")).toBe("channel.errors.intentMissing");
    expect(channelErrorKey("CHANNEL_PROXY_URL_INVALID")).toBe("channel.errors.proxyInvalid");
    expect(channelErrorKey("CHANNEL_SOMETHING_ELSE")).toBeNull();
    expect(channelErrorKey(null)).toBeNull();
  });

  it("turns a proxy rejection from the host into the readable message", () => {
    const t = (key: string) => `t:${key}`;
    const error = new CommandError({
      code: "CHANNEL_PROXY_URL_INVALID",
      message: "invalid connector proxy url",
      retryable: false,
    });
    expect(channelErrorMessage(error, t)).toBe("t:channel.errors.proxyInvalid");
    expect(channelErrorMessage(new Error("boom"), t)).toBe("boom");
  });
});
