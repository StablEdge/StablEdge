/**
 * 搜索输出解析用到的标记是从宿主 Rust search 路由抄来的；这里读 Rust 源码锁定两端一致，
 * 宿主改了文案而前端没跟上时直接失败（否则截断 / 无结果会被静默当成命中行）。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SEARCH_OUTPUT_NO_MATCHES, SEARCH_OUTPUT_TRUNCATED_MARKERS } from "./constants";

const SEARCH_ROUTE_DIR = "src-tauri/src/security/server/routes";
const readRust = (relative: string) =>
  readFileSync(resolve(process.cwd(), SEARCH_ROUTE_DIR, relative), "utf8");

describe("search output markers match the Rust host", () => {
  it("truncated markers appear verbatim in routes/search/output.rs", () => {
    const source = readRust("search/output.rs");
    expect(SEARCH_OUTPUT_TRUNCATED_MARKERS.length).toBeGreaterThan(0);
    for (const marker of SEARCH_OUTPUT_TRUNCATED_MARKERS) {
      expect(source, marker).toContain(marker);
    }
  });

  it("no-matches output appears verbatim in routes/search.rs", () => {
    expect(readRust("search.rs")).toContain(`"${SEARCH_OUTPUT_NO_MATCHES}"`);
  });
});
