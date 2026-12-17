// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  readAssetArrayBuffer,
  readAssetBuffers,
  THEME_ASSET_CHUNK_BYTES,
  toArrayBuffer,
} from "./assetBytes";
import { createThemeAssetPool } from "./themeAssetUrls";
import {
  SHADOW_NONE_VALUE,
  USER_THEME_STYLE_ID,
  buildThemeTokenCss,
  sanitizeTokenValue,
  writeThemeStyle,
} from "./themeTokenCss";
import { applyTypeOffset, normalizeTypeOffset } from "./typeScaleOffset";
import { layoutRevisionOf } from "./themeLayout";
import { themeFontStackPrefix } from "./themeFonts";
import { USER_THEME_TOKENS } from "../../../generated/userThemeTokens";

vi.mock("../../chat-workspace/applyWorkspaceLayoutSnapshot", () => ({
  applyWorkspaceLayoutSnapshot: vi.fn(),
}));

const colorToken = USER_THEME_TOKENS.find((spec) => spec.kind === "color")!;
const shadowToken = USER_THEME_TOKENS.find((spec) => spec.kind === "shadow")!;

describe("assetBytes", () => {
  it("normalizes array buffers, typed views and number arrays", () => {
    expect(new Uint8Array(toArrayBuffer([1, 2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
    const view = new Uint8Array([9, 8, 7, 6]).subarray(1, 3);
    expect(new Uint8Array(toArrayBuffer(view))).toEqual(new Uint8Array([8, 7]));
    const buffer = new Uint8Array([5]).buffer;
    expect(toArrayBuffer(buffer)).toBe(buffer);
  });

  it("reads in chunks and stops on a short chunk", async () => {
    const read = vi.fn(
      async (_offset: number, length: number) => new Uint8Array(Math.min(length, 4)).buffer,
    );
    const parts = await readAssetBuffers(THEME_ASSET_CHUNK_BYTES + 10, read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(parts).toHaveLength(1);
  });

  it("joins chunks into one buffer", async () => {
    const out = await readAssetArrayBuffer(
      THEME_ASSET_CHUNK_BYTES + 1,
      async (offset, length) => new Uint8Array(length).fill(offset === 0 ? 1 : 2).buffer,
    );
    const bytes = new Uint8Array(out);
    expect(bytes.length).toBe(THEME_ASSET_CHUNK_BYTES + 1);
    expect(bytes[0]).toBe(1);
    expect(bytes[bytes.length - 1]).toBe(2);
  });
});

describe("themeTokenCss", () => {
  it("writes light and dark groups for whitelisted tokens only", () => {
    const css = buildThemeTokenCss({
      light: { [colorToken.name]: "#112233", "--not-whitelisted": "#000" },
      dark: { [colorToken.name]: "var(--fg)" },
    });
    expect(css).toContain(`:root:not(.dark) {\n  ${colorToken.name}: #112233;`);
    expect(css).toContain(`:root.dark {\n  ${colorToken.name}: var(--fg);`);
    expect(css).not.toContain("--not-whitelisted");
  });

  it("rejects values that could escape the declaration", () => {
    for (const bad of ["red; }", "url(https://x)", "a{b}", "#fff /* x */", 3]) {
      expect(sanitizeTokenValue(colorToken, bad)).toBeNull();
    }
  });

  it("normalizes shadow none", () => {
    expect(sanitizeTokenValue(shadowToken, "none")).toBe(SHADOW_NONE_VALUE);
  });

  it("mounts the style element last in head and removes it when empty", () => {
    document.head.appendChild(document.createElement("style"));
    writeThemeStyle(":root{}");
    expect(document.head.lastElementChild?.id).toBe(USER_THEME_STYLE_ID);
    writeThemeStyle("");
    expect(document.getElementById(USER_THEME_STYLE_ID)).toBeNull();
  });
});

describe("theme asset pool", () => {
  it("revokes every url it issued", async () => {
    const revoke = vi.fn();
    const pool = createThemeAssetPool(
      [{ hash: "h1", kind: "icon", mime: "image/png", bytes: 2, file: "a.png" }],
      async () => [1, 2],
      () => "blob:one",
      revoke,
    );
    expect(await pool.url("h1")).toBe("blob:one");
    expect(await pool.url("missing")).toBeNull();
    pool.revokeAll();
    expect(revoke).toHaveBeenCalledWith("blob:one");
    expect(await pool.url("h1")).toBeNull();
  });
});

describe("typeScaleOffset", () => {
  const base = { micro: 11, caption: 12, body: 13, "body-lg": 14, subtitle: 15, title: 22 };

  it("keeps floors and monotonic order", () => {
    const offset = normalizeTypeOffset({
      micro: -2,
      caption: -2,
      body: 4,
      "body-lg": -2,
      bogus: 3,
    });
    expect(offset).toEqual({ micro: -2, caption: -2, body: 4, "body-lg": -2 });
    const scale = applyTypeOffset(base, offset);
    expect(scale.micro).toBe(11);
    expect(scale.caption).toBe(12);
    expect(scale.body).toBe(17);
    expect(scale["body-lg"]).toBe(17);
    expect(scale.subtitle).toBe(17);
  });

  it("treats all-zero offsets as none", () => {
    expect(normalizeTypeOffset({ body: 0 })).toBeNull();
  });
});

describe("misc", () => {
  it("hashes layout snapshots stably", () => {
    expect(layoutRevisionOf({ a: 1 })).toBe(layoutRevisionOf({ a: 1 }));
    expect(layoutRevisionOf({ a: 1 })).not.toBe(layoutRevisionOf({ a: 2 }));
  });

  it("orders font prefixes latin first", () => {
    expect(themeFontStackPrefix(["other", "latin"])).toBe('"SE Theme Latin", "SE Theme Other", ');
    expect(themeFontStackPrefix([])).toBe("");
  });
});
