import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import enEditor from "../../i18n/locales/en-US/editor.json";
import zhEditor from "../../i18n/locales/zh-CN/editor.json";
import { localizePinnedSites, pinnedSiteTitle, restorePinnedSeedTitles } from "./pinnedSiteDisplay";

/** 从扁平语言包取值的最小 t：键不存在时回退 defaultValue。 */
function fakeT(bundle: Record<string, string>): TFunction {
  const lookup = (key: string, opts?: { defaultValue?: string }) =>
    bundle[key] ?? opts?.defaultValue ?? key;
  return lookup as unknown as TFunction;
}

const RUST_SEED = { id: "rust", title: "Rust 文档", url: "https://doc.rust-lang.org" };

describe("pinnedSiteTitle（U-17）", () => {
  it("没改过名的预置站点按界面语言显示", () => {
    expect(pinnedSiteTitle(RUST_SEED, fakeT(enEditor))).toBe("Rust documentation");
    expect(pinnedSiteTitle(RUST_SEED, fakeT(zhEditor))).toBe("Rust 文档");
    expect(pinnedSiteTitle({ id: "yuque", title: "语雀" }, fakeT(enEditor))).toBe("Yuque");
  });

  it("用户改过的名字和非预置站点原样显示", () => {
    const t = fakeT(enEditor);
    expect(pinnedSiteTitle({ id: "rust", title: "我的 Rust" }, t)).toBe("我的 Rust");
    expect(pinnedSiteTitle({ id: "custom-1", title: "Rust 文档" }, t)).toBe("Rust 文档");
  });

  it("保存时没改过的展示名写回预置名，改过的保留", () => {
    const t = fakeT(enEditor);
    const shown = localizePinnedSites([RUST_SEED], t);
    expect(shown[0]?.title).toBe("Rust documentation");
    expect(restorePinnedSeedTitles(shown, t)[0]?.title).toBe("Rust 文档");
    const renamed = [{ ...RUST_SEED, title: "Rust std" }];
    expect(restorePinnedSeedTitles(renamed, t)[0]?.title).toBe("Rust std");
  });
});
