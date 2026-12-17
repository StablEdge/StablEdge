import i18n from "i18next";

/** 非 React 模块内按 namespace 取文案（运行时读当前 locale）。 */
export function tNs(ns: string, key: string, options?: Record<string, unknown>): string {
  return i18n.t(`${ns}:${key}`, options);
}

export const tWorkspace = (key: string, options?: Record<string, unknown>) =>
  tNs("workspace", key, options);

export const tEditor = (key: string, options?: Record<string, unknown>) =>
  tNs("editor", key, options);

export const tChat = (key: string, options?: Record<string, unknown>) => tNs("chat", key, options);

export const tSettings = (key: string, options?: Record<string, unknown>) =>
  tNs("settings", key, options);

export const tKb = (key: string, options?: Record<string, unknown>) => tNs("kb", key, options);

export const tSkills = (key: string, options?: Record<string, unknown>) =>
  tNs("skills", key, options);

export const tAuth = (key: string, options?: Record<string, unknown>) => tNs("auth", key, options);

export const tTasks = (key: string, options?: Record<string, unknown>) =>
  tNs("tasks", key, options);
