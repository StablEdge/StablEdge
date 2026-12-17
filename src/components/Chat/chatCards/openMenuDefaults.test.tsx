import { act, renderHook } from "@testing-library/react";
import { FileText } from "../../../shared/ui/icons";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { readOpenWithPrefs } from "../../../features/open-with/openWithPrefs";
import {
  CHOOSER_ENTRY_ID,
  OPEN_ENTRY_ID,
  arrangeDefault,
  choiceOfEntryId,
  useDefaultOpenDecorator,
} from "./openMenuDefaults";
import type { OpenMenuEntry, OpenMenuGroups } from "./openMenuTypes";

function entry(id: string, run: () => unknown = () => undefined): OpenMenuEntry {
  return { id, label: id, icon: FileText, run };
}

const ids = (groups: OpenMenuGroups) => groups.map((group) => group.map((e) => e.id));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useUiPreferences.setState({ values: {} });
});

describe("choiceOfEntryId", () => {
  it("maps menu entries to abstract choices", () => {
    expect(choiceOfEntryId(OPEN_ENTRY_ID.BUILTIN)).toBe("app");
    expect(choiceOfEntryId(CHOOSER_ENTRY_ID.PEEK)).toBe("app");
    expect(choiceOfEntryId(CHOOSER_ENTRY_ID.SYSTEM)).toBe("system");
    expect(choiceOfEntryId(OPEN_ENTRY_ID.REVEAL)).toBe("reveal");
    expect(choiceOfEntryId("editor:word")).toBe("external:word");
    expect(choiceOfEntryId("copyPath")).toBeNull();
    expect(choiceOfEntryId("handler:tok")).toBe("handler:tok");
    // 「选择其他应用…」只弹选择框，本身不是一种打开方式。
    expect(choiceOfEntryId(OPEN_ENTRY_ID.OTHER_APP)).toBeNull();
  });
});

describe("arrangeDefault", () => {
  const groups: OpenMenuGroups = [
    [entry("copyFile")],
    [entry(OPEN_ENTRY_ID.BUILTIN)],
    [entry(OPEN_ENTRY_ID.SYSTEM), entry(OPEN_ENTRY_ID.REVEAL)],
    [entry("editor:word")],
  ];

  it("moves the default group first and the default entry to its top", () => {
    const arranged = arrangeDefault(groups, "reveal");
    expect(ids(arranged)).toEqual([
      ["reveal", "default"],
      ["copyFile"],
      ["builtin"],
      ["editor:word"],
    ]);
    expect(arranged[0][0].isDefault).toBe(true);
    expect(arranged.flat().filter((e) => e.isDefault)).toHaveLength(1);
  });

  it("leaves the menu untouched when the default is not offered", () => {
    const arranged = arrangeDefault(groups, "browser");
    expect(ids(arranged)).toEqual(ids(groups));
    expect(arranged.flat().some((e) => e.isDefault)).toBe(false);
  });
});

describe("useDefaultOpenDecorator", () => {
  it("saves the picked entry as the extension default only when ticked", async () => {
    const runWord = vi.fn();
    const groups: OpenMenuGroups = [
      [entry(OPEN_ENTRY_ID.BUILTIN)],
      [entry("editor:word", runWord)],
    ];
    const { result } = renderHook(() => useDefaultOpenDecorator("D:/a/报告.docx", false));

    let decorated = result.current(groups);
    const toggle = decorated.at(-1)?.[0];
    expect(toggle?.id).toBe(OPEN_ENTRY_ID.SET_DEFAULT);
    expect(toggle?.label).toBe("设为 .docx 文件的默认打开方式");
    expect(decorated[0][0]).toMatchObject({ id: OPEN_ENTRY_ID.BUILTIN, isDefault: true });

    await decorated[1][0].run?.();
    expect(readOpenWithPrefs().exts).toEqual({});

    act(() => toggle?.toggle?.onToggle());
    decorated = result.current(groups);
    expect(decorated.at(-1)?.[0].toggle?.checked).toBe(true);
    await act(async () => {
      await decorated[1][0].run?.();
    });
    expect(runWord).toHaveBeenCalledTimes(2);
    expect(readOpenWithPrefs().exts).toEqual({ docx: "external:word" });
    // 存完后默认项随之改为 Word。
    expect(result.current(groups)[0][0]).toMatchObject({ id: "editor:word", isDefault: true });
  });

  it("does not save when the entry fails to open", async () => {
    const failing = entry(OPEN_ENTRY_ID.SYSTEM, () => Promise.reject(new Error("boom")));
    const { result } = renderHook(() => useDefaultOpenDecorator("D:/a.docx", false));
    act(() =>
      result
        .current([[failing]])
        .at(-1)?.[0]
        .toggle?.onToggle(),
    );
    await expect(result.current([[failing]])[0][0].run?.()).rejects.toThrow("boom");
    expect(readOpenWithPrefs().exts).toEqual({});
  });

  it("offers no tick box for folders or files without an extension", () => {
    const groups: OpenMenuGroups = [[entry(OPEN_ENTRY_ID.SYSTEM)]];
    const folder = renderHook(() => useDefaultOpenDecorator("D:/proj", true)).result.current;
    expect(folder(groups)).toBe(groups);
    const bare = renderHook(() => useDefaultOpenDecorator("D:/proj/Makefile", false)).result
      .current;
    expect(
      bare(groups)
        .flat()
        .some((e) => e.id === OPEN_ENTRY_ID.SET_DEFAULT),
    ).toBe(false);
  });
});
