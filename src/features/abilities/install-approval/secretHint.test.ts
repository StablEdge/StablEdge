import { describe, expect, it } from "vitest";
import { detectSecretLike, valueShapeReason } from "./secretHint";

const indexes = (entries: string[]) => detectSecretLike(entries).map((hit) => hit.index);

describe("detectSecretLike 命中", () => {
  it("厂商前缀与 Bearer", () => {
    expect(valueShapeReason("sk-abcdefghijklmnopqrstuvwx")).toBe("prefix");
    expect(valueShapeReason("ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")).toBe("prefix");
    expect(valueShapeReason("github_pat_11ABCDEFG0123456789_abcdefghij")).toBe("prefix");
    expect(valueShapeReason("xoxb-1234567890-abcdefghij")).toBe("prefix");
    expect(valueShapeReason("AKIAIOSFODNN7EXAMPLE")).toBe("prefix");
    expect(valueShapeReason("Authorization: Bearer abcdEFGH1234ijklMNOP")).toBe("bearer");
  });

  it("高熵 hex / base64", () => {
    expect(valueShapeReason("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b")).toBe("entropy");
    expect(valueShapeReason("Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MGFiY2RlZg9X")).toBe("entropy");
  });

  it("键名 + 值的参数形态", () => {
    expect(indexes(["--token=abcdefgh123"])).toEqual([0]);
    expect(indexes(["-y", "server", "--api-key", "mysecretvalue1"])).toEqual([3]);
    expect(indexes(["GITHUB_TOKEN=plainvalue99"])).toEqual([0]);
    expect(detectSecretLike(["--password", "hunter2hunter2"])[0].reason).toBe("flag_value");
  });
});

describe("detectSecretLike 不命中", () => {
  it("普通参数、路径、包名、短开关值", () => {
    expect(
      indexes([
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "D:\\work",
        "install",
        "--global",
        "--max-tokens=4096",
        "--auth=none",
        "--token-file",
        "C:\\keys\\token.txt",
        "--author",
        "someone-long-name",
        "abcdefghijklmnopqrstuvwxyzabcdefgh",
      ]),
    ).toEqual([]);
  });

  it("开关后面紧跟另一个开关", () => {
    expect(indexes(["--token", "--verbose"])).toEqual([]);
  });
});

describe("detectSecretLike 变量引用与空值", () => {
  it("${VAR} / $VAR / %VAR% / 空值都不报", () => {
    expect(
      indexes([
        "--token=${GITHUB_TOKEN}",
        "--api-key",
        "$OPENAI_API_KEY",
        "API_KEY=%MY_KEY%",
        "--password=",
        "--secret",
        "",
        '--token="${TOKEN}"',
      ]),
    ).toEqual([]);
  });
});
