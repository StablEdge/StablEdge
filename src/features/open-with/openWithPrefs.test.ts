import { beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { OPEN_WITH_PREFS_VERSION, PREF_KEY_OPEN_WITH } from "./openWithConstants";
import {
  currentOs,
  emptyPrefs,
  parseOpenWithPrefs,
  readOpenWithPrefs,
  pruneHandlerNames,
  resetOpenWithPrefs,
  saveCategoryDefault,
  saveHandlerDefault,
  saveExtDefault,
  saveExtSetting,
  withCategorySetting,
  withExtSetting,
} from "./openWithPrefs";

const raw = (data: unknown) => JSON.stringify(data);

describe("parseOpenWithPrefs", () => {
  it("returns defaults for missing, corrupt or wrong-version data", () => {
    expect(parseOpenWithPrefs(undefined, "windows")).toEqual(emptyPrefs("windows"));
    expect(parseOpenWithPrefs("{oops", "windows")).toEqual(emptyPrefs("windows"));
    expect(
      parseOpenWithPrefs(
        raw({ v: 99, os: "windows", categories: { office: "system" } }),
        "windows",
      ),
    ).toEqual(emptyPrefs("windows"));
  });

  it("drops illegal entries one by one and keeps the rest", () => {
    const prefs = parseOpenWithPrefs(
      raw({
        v: OPEN_WITH_PREFS_VERSION,
        os: "windows",
        categories: { office: "system", image: "external:word", nope: "app", pdf: 3 },
        exts: { DOCX: "external:word", exe: "system", ps1: "handler:t", txt: "inherit", md: "x" },
      }),
      "windows",
    );
    expect(prefs.categories).toEqual({ office: "system" });
    expect(prefs.exts).toEqual({ docx: "external:word", txt: "inherit" });
  });

  it("voids machine-bound choices written on another OS", () => {
    const prefs = parseOpenWithPrefs(
      raw({
        v: OPEN_WITH_PREFS_VERSION,
        os: "macos",
        categories: { office: "external:word", text: "system" },
        exts: { xlsx: "handler:abc", md: "system" },
        handlerNames: { abc: "Numbers" },
      }),
      "windows",
    );
    expect(prefs.os).toBe("windows");
    expect(prefs.categories).toEqual({ text: "system" });
    expect(prefs.exts).toEqual({ md: "system" });
    expect(prefs.handlerNames).toBeUndefined();
  });

  it("maps navigator platforms to OS names", () => {
    expect(currentOs("Win32")).toBe("windows");
    expect(currentOs("MacIntel")).toBe("macos");
    expect(currentOs("Linux x86_64")).toBe("linux");
  });
});

describe("pure setters", () => {
  it("removes extension rules that equal the inherited value", () => {
    const base = withCategorySetting(emptyPrefs("windows"), "office", "system");
    expect(withExtSetting(base, "DOCX", "external:word").exts).toEqual({ docx: "external:word" });
    expect(withExtSetting(base, "docx", "system").exts).toEqual({});
    expect(withExtSetting({ ...base, exts: { docx: "app" } }, "docx", "inherit").exts).toEqual({});
    expect(withExtSetting(emptyPrefs("windows"), "docx", "app").exts).toEqual({});
  });

  it("removes category values that equal the default", () => {
    const set = withCategorySetting(emptyPrefs("windows"), "media", "reveal");
    expect(set.categories).toEqual({ media: "reveal" });
    expect(withCategorySetting(set, "media", "system").categories).toEqual({});
  });
});

describe("persisted setters", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });

  it("saves an allowed extension default and reads it back", () => {
    expect(saveExtDefault("xlsx", "external:excel")).toBe(true);
    expect(readOpenWithPrefs().exts).toEqual({ xlsx: "external:excel" });
    expect(JSON.parse(useUiPreferences.getState().values[PREF_KEY_OPEN_WITH]).v).toBe(
      OPEN_WITH_PREFS_VERSION,
    );
  });

  it("refuses to store choices outside the allowed set", () => {
    expect(saveExtDefault("exe", "system")).toBe(false);
    expect(saveExtSetting("bat", "handler:tok")).toBe(false);
    expect(saveExtDefault("", "app")).toBe(false);
    expect(saveCategoryDefault("image", "external:word")).toBe(false);
    expect(useUiPreferences.getState().values[PREF_KEY_OPEN_WITH]).toBeUndefined();
  });

  it("saves categories and resets everything", () => {
    expect(saveCategoryDefault("office", "system")).toBe(true);
    expect(saveExtSetting("docx", "inherit")).toBe(true);
    expect(readOpenWithPrefs().categories).toEqual({ office: "system" });
    resetOpenWithPrefs();
    expect(readOpenWithPrefs().categories).toEqual({});
    expect(readOpenWithPrefs().exts).toEqual({});
  });

  it("saves a chosen app with its display name for an extension or a category", () => {
    expect(saveHandlerDefault({ ext: "docx" }, "t1", "WPS Office")).toBe(true);
    expect(saveHandlerDefault({ category: "image" }, "t2", "Photos")).toBe(true);
    const prefs = readOpenWithPrefs();
    expect(prefs.exts).toEqual({ docx: "handler:t1" });
    expect(prefs.categories).toEqual({ image: "handler:t2" });
    expect(prefs.handlerNames).toEqual({ t1: "WPS Office", t2: "Photos" });
  });

  it("never stores a chosen app for scripts or executables", () => {
    expect(saveHandlerDefault({ ext: "ps1" }, "t", "PowerShell")).toBe(false);
    expect(saveHandlerDefault({ category: "executable" }, "t", "x")).toBe(false);
    expect(saveHandlerDefault({ ext: "" }, "t", "x")).toBe(false);
    expect(useUiPreferences.getState().values[PREF_KEY_OPEN_WITH]).toBeUndefined();
  });

  it("drops display names that are no longer referenced", () => {
    saveHandlerDefault({ ext: "docx" }, "t1", "WPS Office");
    saveExtSetting("docx", "system");
    expect(readOpenWithPrefs().handlerNames).toBeUndefined();
    const kept = pruneHandlerNames({
      ...emptyPrefs("windows"),
      exts: { pdf: "handler:a" },
      handlerNames: { a: "Acrobat", stale: "Old" },
    });
    expect(kept.handlerNames).toEqual({ a: "Acrobat" });
  });
});
