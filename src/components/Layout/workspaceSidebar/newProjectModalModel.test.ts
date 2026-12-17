import { describe, expect, it } from "vitest";

import { COMPOSITE_MIN_MEMBERS } from "./constants";
import {
  firstInvalidField,
  nameAfterProfileSaved,
  NEW_PROJECT_ERROR_KEY,
  type NewProjectDraft,
  REMOTE_DEFAULT_PATH,
  remoteProjectNameFor,
  validateNewProject,
  visibleFieldErrors,
} from "./newProjectModalModel";

describe("remoteProjectNameFor", () => {
  const profile = { name: "我的服务器", username: "deploy" };

  it("路径末段是连接用户名（home 目录）时用连接名", () => {
    expect(remoteProjectNameFor("/home/deploy", profile)).toBe("我的服务器");
    expect(remoteProjectNameFor("/home/deploy/", profile)).toBe("我的服务器");
  });

  it("其他路径照旧取末段", () => {
    expect(remoteProjectNameFor("/home/deploy/proj", profile)).toBe("proj");
    expect(remoteProjectNameFor("/srv/api", profile)).toBe("api");
  });

  it("没有连接或连接名为空时回落到末段", () => {
    expect(remoteProjectNameFor("/home/deploy", null)).toBe("deploy");
    expect(remoteProjectNameFor("/home/deploy", { name: "  ", username: "deploy" })).toBe("deploy");
  });

  it("连接名会去掉首尾空白", () => {
    expect(remoteProjectNameFor("/root", { name: " 生产机 ", username: "root" })).toBe("生产机");
  });
});

describe("nameAfterProfileSaved", () => {
  it("项目名未定时用去掉首尾空白的连接名预填", () => {
    expect(nameAfterProfileSaved(false, "我的服务器")).toBe("我的服务器");
    expect(nameAfterProfileSaved(false, "  生产机 ")).toBe("生产机");
  });

  it("项目名已定时不改", () => {
    expect(nameAfterProfileSaved(true, "我的服务器")).toBeNull();
  });

  it("连接名为空或全空白时不改", () => {
    expect(nameAfterProfileSaved(false, "")).toBeNull();
    expect(nameAfterProfileSaved(false, "   ")).toBeNull();
  });
});

describe("validateNewProject", () => {
  const draft = (overrides: Partial<NewProjectDraft>): NewProjectDraft => ({
    source: "local",
    localPath: null,
    profileId: null,
    remotePath: REMOTE_DEFAULT_PATH,
    name: "",
    memberCount: 0,
    ...overrides,
  });

  it("本地：没选文件夹、名称只有空白都报错，齐了就没有错", () => {
    expect(validateNewProject(draft({ name: "  " }))).toEqual({
      path: NEW_PROJECT_ERROR_KEY.PICK_FOLDER,
      name: NEW_PROJECT_ERROR_KEY.NAME_REQUIRED,
    });
    expect(validateNewProject(draft({ localPath: "D:\\app", name: "app" }))).toEqual({});
  });

  it("远程：先要连接，再要选一个非根的远端目录", () => {
    expect(validateNewProject(draft({ source: "remote", name: "x" }))).toEqual({
      profile: NEW_PROJECT_ERROR_KEY.PICK_PROFILE,
    });
    expect(validateNewProject(draft({ source: "remote", profileId: "p", name: "x" }))).toEqual({
      path: NEW_PROJECT_ERROR_KEY.PICK_FOLDER,
    });
  });

  it("联调组：成员不够最少人数时报错", () => {
    const few = draft({ source: "composite", name: "g", memberCount: COMPOSITE_MIN_MEMBERS - 1 });
    expect(validateNewProject(few)).toEqual({ members: NEW_PROJECT_ERROR_KEY.MEMBERS });
    const enough = { ...few, memberCount: COMPOSITE_MIN_MEMBERS };
    expect(validateNewProject(enough)).toEqual({});
  });

  it("焦点跳到页面上最靠上的出错字段", () => {
    expect(firstInvalidField({ name: "n", path: "p" })).toBe("path");
    expect(firstInvalidField({ name: "n", profile: "p" })).toBe("profile");
    expect(firstInvalidField({})).toBeNull();
  });

  it("只显示提交时报过且现在仍不对的字段", () => {
    const flagged = { path: "a", name: "b" };
    expect(visibleFieldErrors(flagged, { name: "b" })).toEqual({ name: "b" });
    expect(visibleFieldErrors({}, { name: "b" })).toEqual({});
  });
});
