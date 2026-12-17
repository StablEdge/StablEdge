import { describe, expect, it } from "vitest";
import {
  PLATFORM_TOKEN_PREFIXES,
  redactCredentialValue,
  redactCredentials,
  redactLogValue,
} from "./redact";

const REDACTED = "[REDACTED]";
/** 与 python/app/test_platform_token_prefixes.py 的 TOKEN_BODY 相同。 */
const TOKEN_BODY = "A1b2C3d4E5f6G7h8I9j0_k-L";

describe("redactCredentials：与 Python redact_credentials 同组样本", () => {
  it("遮常见凭据形状（test_logging_redaction 样本，去掉邮箱断言）", () => {
    const out = redactCredentials(
      "Authorization: Bearer abc.def.ghi?access_token=secret-token " +
        "api_key=sk-live refresh_token:rt-123 " +
        "raw=sk-1234567890abcdefghijklmnop alice@example.com",
    );
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("secret-token");
    expect(out).not.toContain("sk-live");
    expect(out).not.toContain("rt-123");
    expect(out).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("api_key=[REDACTED]");
    // 凭据档不遮邮箱。
    expect(out).toContain("alice@example.com");
  });

  it("遮驼峰键名", () => {
    const out = redactCredentials(
      "accessToken=at-123 refreshToken:rt-456 apiKey=sk-live backendToken=bt",
    );
    expect(out).toBe(
      "accessToken=[REDACTED] refreshToken=[REDACTED] apiKey=[REDACTED] backendToken=[REDACTED]",
    );
  });

  it("_self_test 样本", () => {
    const samples = [
      "Authorization: Bearer abc.def.ghi?access_token=secret",
      "api_key=sk-live-123 refresh_token:rt-456",
      "raw key sk-1234567890abcdefghijklmnop",
    ];
    const out = samples.map(redactCredentials).join("\n");
    for (const leaked of [
      "abc.def.ghi",
      "secret",
      "sk-live-123",
      "sk-1234567890abcdefghijklmnop",
      "rt-456",
    ]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("查询串里的 token 被遮", () => {
    expect(redactCredentials("/cb?access_token=sk-1234567890abcdefghij&x=1")).toBe(
      "/cb?access_token=[REDACTED]&x=1",
    );
  });

  it.each(PLATFORM_TOKEN_PREFIXES)("平台令牌 %s 按值形状遮", (prefix) => {
    const token = `${prefix}${TOKEN_BODY}`;
    expect(redactCredentials(`pushed with ${token} done`)).toBe(`pushed with ${REDACTED} done`);
  });

  it("短前缀词保留", () => {
    const raw = "ghp_short glpat-abc github_pat_x";
    expect(redactCredentials(raw)).toBe(raw);
  });

  it("PEM 私钥整段遮掉（TS 独有规则）", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\nxyz\n-----END RSA PRIVATE KEY-----";
    expect(redactCredentials(`before\n${pem}\nafter`)).toBe(`before\n${REDACTED}\nafter`);
  });

  it("已知差异：裸 key 不算凭据键名", () => {
    // logging_redaction.SENSITIVE_KEY_PATTERN 仍含裸 `key`，会把 `key: enter` 遮掉；
    // 这是 0.4.5 里单独评估的残留问题，TS 凭据档有意不跟（口径对齐 plugin_redaction）。
    expect(redactCredentials("press key: enter")).toBe("press key: enter");
    expect(redactCredentials("?key=abc")).toBe("?key=abc");
  });

  it("不遮邮箱与用户目录", () => {
    const raw = "mail bob@example.com file C:\\Users\\alice\\a.txt /Users/alice/b";
    expect(redactCredentials(raw)).toBe(raw);
  });
});

describe("redactCredentialValue：与 Python redact_tool_value 同组样本", () => {
  it("裸 key 字段原样保留", () => {
    expect(redactCredentialValue({ key: "enter" })).toEqual({ key: "enter" });
  });

  it.each(["ghp_", "github_pat_", "glpat-"])("key 字段的值是平台令牌 %s 时仍遮", (prefix) => {
    expect(redactCredentialValue({ key: `${prefix}${TOKEN_BODY}` })).toEqual({ key: REDACTED });
  });

  it("key 字段的值是 sk- / Bearer 时按值形状遮", () => {
    expect(redactCredentialValue({ key: "sk-1234567890abcdefghijklmnop" })).toEqual({
      key: REDACTED,
    });
    expect(redactCredentialValue({ key: "Bearer abcdefgh12345" })).toEqual({
      key: `Bearer ${REDACTED}`,
    });
  });

  it("凭据键名整值替换，嵌套与数组递归", () => {
    const out = redactCredentialValue({
      apiKey: "x",
      api_key: "y",
      access_token: "z",
      Authorization: "Basic q",
      nested: [{ password: "p", note: "ok" }],
      count: 3,
    });
    expect(out).toEqual({
      apiKey: REDACTED,
      api_key: REDACTED,
      access_token: REDACTED,
      Authorization: REDACTED,
      nested: [{ password: REDACTED, note: "ok" }],
      count: 3,
    });
  });

  it("循环引用不爆栈", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    expect(redactCredentialValue(a)).toEqual({ name: "a", self: "[Circular]" });
  });
});

describe("redactLogValue 不变", () => {
  it("日志档仍遮邮箱、用户目录和裸 key", () => {
    expect(redactLogValue("bob@example.com key=enter C:\\Users\\alice\\a")).toBe(
      "[EMAIL_REDACTED] key=[REDACTED] C:\\Users\\[USER]\\a",
    );
  });
});
