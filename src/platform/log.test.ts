import { describe, expect, it } from "vitest";
import { redactLogValue } from "./log";

describe("redactLogValue", () => {
  it("redacts tokens in strings", () => {
    const out = redactLogValue(
      "Authorization: Bearer abc.def.ghi?access_token=secret-token key sk-1234567890abcdefghijklmnop",
    );

    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("access_token=[REDACTED]");
    expect(String(out)).not.toContain("abc.def.ghi");
    expect(String(out)).not.toContain("secret-token");
    expect(String(out)).not.toContain("sk-1234567890abcdefghijklmnop");
  });

  it("redacts sensitive object keys and nested email addresses", () => {
    const out = redactLogValue({
      access_token: "plain-token",
      accessToken: "camel-token",
      refreshToken: "refresh-token",
      apiKey: "sk-live",
      profile: { email: "alice@example.com" },
    });

    expect(out).toEqual({
      access_token: "[REDACTED]",
      accessToken: "[REDACTED]",
      refreshToken: "[REDACTED]",
      apiKey: "[REDACTED]",
      profile: { email: "[EMAIL_REDACTED]" },
    });
  });

  it("redacts the account name in Windows and macOS home paths", () => {
    const out = String(
      redactLogValue(
        [
          String.raw`open C:\Users\alice\AppData\db.sqlite failed`,
          String.raw`json "D:\\Users\\bob\\x.txt"`,
          "mixed c:/Users/carol/work",
          String.raw`long \\?\C:\Users\John Doe\proj`,
          "mac /Users/dave/Library/x and file:///Users/erin/y",
        ].join(" | "),
      ),
    );

    for (const name of ["alice", "bob", "carol", "John", "Doe", "dave", "erin"]) {
      expect(out).not.toContain(name);
    }
    expect(out).toContain(String.raw`C:\Users\[USER]\AppData\db.sqlite`);
    expect(out).toContain(String.raw`D:\\Users\\[USER]\\x.txt`);
    expect(out).toContain("c:/Users/[USER]/work");
    expect(out).toContain("/Users/[USER]/Library/x");
    expect(out).toContain("file:///Users/[USER]/y");
  });

  it("redacts home paths inside Error messages and nested objects", () => {
    const out = redactLogValue({
      err: new Error(String.raw`EACCES C:\Users\alice\a.db`),
      detail: { path: "/Users/bob/x" },
    });
    expect(out).toEqual({
      err: { name: "Error", message: String.raw`EACCES C:\Users\[USER]\a.db` },
      detail: { path: "/Users/[USER]/x" },
    });
  });

  it("leaves unrelated paths alone", () => {
    const input = "/usr/local/Users.txt and https://example.test/api/Users/list";
    expect(redactLogValue(input)).toBe(input);
  });

  it("handles Error and circular references", () => {
    const value: { self?: unknown; err: Error } = {
      err: new Error("refresh_token=rt-123 failed"),
    };
    value.self = value;

    const out = redactLogValue(value) as Record<string, unknown>;

    expect(out.self).toBe("[Circular]");
    expect(out.err).toEqual({
      name: "Error",
      message: "refresh_token=[REDACTED] failed",
    });
  });
});
