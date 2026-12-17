import { describe, expect, it } from "vitest";
import { channelSecretInvalid, channelSecretReady, isValidWebhookUrl } from "./channelSecret";

const URL_ENTRY = { secretIsUrl: true };
const TOKEN_ENTRY = {};

describe("isValidWebhookUrl", () => {
  it("只收带主机的 http / https 地址", () => {
    expect(isValidWebhookUrl("https://example.com/hook")).toBe(true);
    expect(isValidWebhookUrl("http://127.0.0.1:8080/in?k=v")).toBe(true);
    expect(isValidWebhookUrl("example.com/hook")).toBe(false);
    expect(isValidWebhookUrl("ftp://example.com/hook")).toBe(false);
    expect(isValidWebhookUrl("https://")).toBe(false);
    expect(isValidWebhookUrl("")).toBe(false);
  });

  it("带空白的不算合格地址（交给连接器会直接请求失败）", () => {
    expect(isValidWebhookUrl(" https://example.com/hook")).toBe(false);
    expect(isValidWebhookUrl("https://example.com/a b")).toBe(false);
  });
});

describe("channelSecretReady / channelSecretInvalid", () => {
  it("token 型凭据只看非空，从不判格式", () => {
    expect(channelSecretReady(TOKEN_ENTRY, "123:abc")).toBe(true);
    expect(channelSecretReady(TOKEN_ENTRY, "   ")).toBe(false);
    expect(channelSecretInvalid(TOKEN_ENTRY, "not a url")).toBe(false);
    expect(channelSecretReady(undefined, "x")).toBe(true);
  });

  it("地址型凭据空着不标红，填了不合格才标红并拦住", () => {
    expect(channelSecretInvalid(URL_ENTRY, "")).toBe(false);
    expect(channelSecretReady(URL_ENTRY, "")).toBe(false);
    expect(channelSecretInvalid(URL_ENTRY, "example.com")).toBe(true);
    expect(channelSecretReady(URL_ENTRY, "example.com")).toBe(false);
    expect(channelSecretReady(URL_ENTRY, "https://example.com/hook")).toBe(true);
  });
});
