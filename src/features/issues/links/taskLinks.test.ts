import { describe, expect, it } from "vitest";
import {
  TASK_LINK_ERROR,
  TASK_LINK_SUMMARY_MAX_CHARS,
  TASK_LINK_URL_MAX_CHARS,
  TASK_LINKS_MAX,
} from "./constants";
import {
  taskLinkLine,
  taskLinksValid,
  validateTaskLink,
  validateTaskLinks,
  type TaskLink,
} from "./taskLinks";

const BASE = "https://example.com/";

/** 恰好 `length` 个字符的 https 地址。 */
function urlOfLength(length: number): string {
  return BASE + "a".repeat(length - BASE.length);
}

const link = (url: string, summary = ""): TaskLink => ({ url, summary });

describe("validateTaskLink", () => {
  it("url 长度 2048 通过、2049 被拒（UB 5621）", () => {
    expect(urlOfLength(TASK_LINK_URL_MAX_CHARS)).toHaveLength(2048);
    expect(validateTaskLink(link(urlOfLength(TASK_LINK_URL_MAX_CHARS)))).toBeNull();
    expect(validateTaskLink(link(urlOfLength(TASK_LINK_URL_MAX_CHARS + 1)))).toBe(
      TASK_LINK_ERROR.urlTooLong,
    );
  });

  it("url 必填：空串与全空白都拒", () => {
    expect(validateTaskLink(link(""))).toBe(TASK_LINK_ERROR.urlRequired);
    expect(validateTaskLink(link("   "))).toBe(TASK_LINK_ERROR.urlRequired);
  });

  it("只收 https：http、ftp、javascript 被拒（UB 5626）", () => {
    expect(validateTaskLink(link("http://example.com"))).toBe(TASK_LINK_ERROR.urlNotHttps);
    expect(validateTaskLink(link("ftp://example.com/f"))).toBe(TASK_LINK_ERROR.urlNotHttps);
    expect(validateTaskLink(link("javascript:alert(1)"))).toBe(TASK_LINK_ERROR.urlNotHttps);
  });

  it("缺 host 被拒（UB 5626）", () => {
    for (const url of [
      "https://",
      "https:///path",
      "https:example.com",
      "example.com",
      "https://?q",
    ]) {
      expect(validateTaskLink(link(url))).toBe(TASK_LINK_ERROR.urlNoHost);
    }
  });

  it("首尾空白去掉后合法的照收；大写协议也收", () => {
    expect(validateTaskLink(link("  https://example.com/doc  "))).toBeNull();
    expect(validateTaskLink(link("HTTPS://Example.com"))).toBeNull();
  });

  it("summary 可空，300 通过、301 被拒", () => {
    expect(validateTaskLink(link(BASE, ""))).toBeNull();
    expect(validateTaskLink(link(BASE, "字".repeat(TASK_LINK_SUMMARY_MAX_CHARS)))).toBeNull();
    expect(validateTaskLink(link(BASE, "字".repeat(TASK_LINK_SUMMARY_MAX_CHARS + 1)))).toBe(
      TASK_LINK_ERROR.summaryTooLong,
    );
  });
});

describe("validateTaskLinks", () => {
  it("20 条全收，第 21 条被拒（UB 5621）", () => {
    const twenty = Array.from({ length: TASK_LINKS_MAX }, (_, i) => link(`${BASE}${i}`));
    expect(taskLinksValid(twenty)).toBe(true);
    const results = validateTaskLinks([...twenty, link(`${BASE}21`)]);
    expect(results).toHaveLength(21);
    expect(results.slice(0, TASK_LINKS_MAX).every((r) => r === null)).toBe(true);
    expect(results[TASK_LINKS_MAX]).toBe(TASK_LINK_ERROR.tooMany);
    expect(taskLinksValid([...twenty, link(`${BASE}21`)])).toBe(false);
  });

  it("逐条给出各自的问题", () => {
    expect(validateTaskLinks([link(BASE), link("http://x.com"), link("")])).toEqual([
      null,
      TASK_LINK_ERROR.urlNotHttps,
      TASK_LINK_ERROR.urlRequired,
    ]);
  });
});

describe("taskLinkLine", () => {
  it("有摘要写 `- {摘要}：{url}`，摘要为空写 `- {url}`", () => {
    expect(taskLinkLine(link("https://example.com/doc", "需求文档"))).toBe(
      "- 需求文档：https://example.com/doc",
    );
    expect(taskLinkLine(link("https://example.com/doc"))).toBe("- https://example.com/doc");
    expect(taskLinkLine(link(" https://example.com/doc ", "  "))).toBe("- https://example.com/doc");
  });
});
