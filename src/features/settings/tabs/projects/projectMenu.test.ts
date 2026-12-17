/**
 * 设置 › 项目的行菜单（设计稿 §3.2）：已归档 / 使用中两套菜单项，有对话在跑时「归档」置灰，
 * 远端和联调组没有「在资源管理器中显示」。
 */
import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";
import { archivedThreadMenuEntries, projectMenuEntries } from "./projectMenu";

const t = ((key: string, options?: { count?: number }) =>
  options?.count === undefined ? key : `${key}:${options.count}`) as unknown as TFunction;

const actions = () => ({
  open: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  reveal: vi.fn(),
  remove: vi.fn(),
});

const keys = (entries: ReturnType<typeof projectMenuEntries>) =>
  entries.map((entry) => (entry === null ? "─" : entry.key));

describe("projectMenuEntries", () => {
  it("已归档：恢复到侧栏 / 在资源管理器中显示 ─ 删除项目…", () => {
    const entries = projectMenuEntries(
      t,
      { archived: true, kind: "local", runningCount: 0 },
      actions(),
    );
    expect(keys(entries)).toEqual(["restore", "reveal", "─", "delete"]);
    expect(entries.at(-1)?.danger).toBe(true);
  });

  it("使用中：打开项目 / 归档 / 在资源管理器中显示 ─ 删除项目…", () => {
    const entries = projectMenuEntries(
      t,
      { archived: false, kind: "local", runningCount: 0 },
      actions(),
    );
    expect(keys(entries)).toEqual(["open", "archive", "reveal", "─", "delete"]);
    expect(entries[1]?.disabled).toBe(false);
  });

  it("有对话在跑：归档置灰，悬停说明带个数", () => {
    const entries = projectMenuEntries(
      t,
      { archived: false, kind: "local", runningCount: 3 },
      actions(),
    );
    const archive = entries.find((entry) => entry?.key === "archive");
    expect(archive?.disabled).toBe(true);
    expect(archive?.title).toBe("projects.notice.archiveRunning:3");
  });

  it("SSH 与联调组不给「在资源管理器中显示」", () => {
    for (const kind of ["ssh", "composite"]) {
      expect(
        keys(projectMenuEntries(t, { archived: false, kind, runningCount: 0 }, actions())),
      ).toEqual(["open", "archive", "─", "delete"]);
    }
  });

  it("菜单项调到对应动作", () => {
    const spy = actions();
    const entries = projectMenuEntries(t, { archived: true, kind: "local", runningCount: 0 }, spy);
    entries.find((entry) => entry?.key === "restore")?.onSelect();
    entries.find((entry) => entry?.key === "delete")?.onSelect();
    expect(spy.restore).toHaveBeenCalledTimes(1);
    expect(spy.remove).toHaveBeenCalledTimes(1);
    expect(spy.archive).not.toHaveBeenCalled();
  });
});

describe("archivedThreadMenuEntries", () => {
  it("恢复 ─ 彻底删除…（危险项）", () => {
    const entries = archivedThreadMenuEntries(t, { restore: vi.fn(), purge: vi.fn() });
    expect(keys(entries)).toEqual(["restore", "─", "purge"]);
    expect(entries[2]?.danger).toBe(true);
  });
});
