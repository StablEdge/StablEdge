import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PERSIST_KEY } from "../platform/storage";
import {
  FILE_VIEW_MODE,
  migrateFilePreviewMode,
  useFilePreviewing,
  useFilePreviewModeStore,
  useFileViewMode,
} from "./filePreviewModeStore";

const modeOf = (path: string) => {
  const s = useFilePreviewModeStore.getState();
  const key = path.replace(/\\/g, "/").toLocaleLowerCase();
  return s.modeByPath[key] ?? s.defaultMode;
};

describe("filePreviewModeStore · 并排", () => {
  beforeEach(() => {
    useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  });

  it("设为 split 后按路径读回，路径大小写与分隔符归一", () => {
    useFilePreviewModeStore.getState().setViewMode("D:\\Proj\\Page.HTML", FILE_VIEW_MODE.SPLIT);
    expect(modeOf("d:/proj/page.html")).toBe(FILE_VIEW_MODE.SPLIT);
    const { result } = renderHook(() => useFileViewMode("D:/PROJ/page.html"));
    expect(result.current).toBe(FILE_VIEW_MODE.SPLIT);
  });

  it("默认值设为 split：没单独设置过的文件按并排打开", () => {
    useFilePreviewModeStore.getState().setDefaultMode(FILE_VIEW_MODE.SPLIT);
    const { result } = renderHook(() => useFileViewMode("/x/new.md"));
    expect(result.current).toBe(FILE_VIEW_MODE.SPLIT);
    act(() => useFilePreviewModeStore.getState().setViewMode("/x/new.md", FILE_VIEW_MODE.SPLIT));
    expect(useFilePreviewModeStore.getState().modeByPath).toEqual({});
  });

  it("旧接口 useFilePreviewing 把并排视为预览中", () => {
    useFilePreviewModeStore.getState().setViewMode("/x/a.html", FILE_VIEW_MODE.SPLIT);
    const { result } = renderHook(() => useFilePreviewing("/x/a.html"));
    expect(result.current).toBe(true);
    act(() => useFilePreviewModeStore.getState().setPreviewing("/x/a.html", false));
    expect(result.current).toBe(false);
  });

  it("v1 的 preview / code 迁移后不变", () => {
    const migrated = migrateFilePreviewMode(
      { defaultMode: "code", modeByPath: { "/x/a.md": "preview" } },
      1,
    );
    expect(migrated).toEqual({ defaultMode: "code", modeByPath: { "/x/a.md": "preview" } });
  });

  it("v0 的 codeByPath 迁移成逐文件 code", () => {
    const migrated = migrateFilePreviewMode({ codeByPath: { "/x/a.md": true } }, 0);
    expect(migrated).toEqual({ defaultMode: "preview", modeByPath: { "/x/a.md": "code" } });
  });

  it("未知值回落到默认值", () => {
    const migrated = migrateFilePreviewMode(
      { defaultMode: "weird", modeByPath: { "/x/a.md": "zoom", "/x/b.md": "split" } },
      1,
    );
    expect(migrated).toEqual({ defaultMode: "preview", modeByPath: { "/x/b.md": "split" } });
    expect(migrateFilePreviewMode(null, 1)).toEqual({ defaultMode: "preview", modeByPath: {} });
  });

  it("模拟重启：从存储回读后文件仍按 split 打开", async () => {
    localStorage.setItem(
      PERSIST_KEY.FILE_PREVIEW_MODE_V1,
      JSON.stringify({
        state: { defaultMode: "preview", modeByPath: { "/x/page.html": "split" } },
        version: 2,
      }),
    );
    await useFilePreviewModeStore.persist.rehydrate();
    expect(modeOf("/x/page.html")).toBe(FILE_VIEW_MODE.SPLIT);
  });

  it("模拟升级：v1 存储回读时 preview / code 原样保留", async () => {
    localStorage.setItem(
      PERSIST_KEY.FILE_PREVIEW_MODE_V1,
      JSON.stringify({
        state: { defaultMode: "preview", modeByPath: { "/x/a.md": "code" } },
        version: 1,
      }),
    );
    await useFilePreviewModeStore.persist.rehydrate();
    expect(modeOf("/x/a.md")).toBe(FILE_VIEW_MODE.CODE);
    expect(modeOf("/x/b.md")).toBe(FILE_VIEW_MODE.PREVIEW);
  });
});
