/**
 * 主题操作：载入 / 应用（含 15 秒试用）/ 保留 / 撤回 / 重置 / 删除 / 导出 / 刷新主题库。
 *
 * 应用即生效：宿主写 active.json 并广播 `ui_theme_changed`，各窗口的 SkinBridge 自己重新 load。
 * 应用后 15 秒内不点「保留」就自动撤回（防止主题把界面弄得没法操作）。
 *
 * 布局（细节见 `themeLayoutActions`）：应用带摆放的主题且用户勾了「同时应用布局」时，先在本地
 * 铺主题的摆放，再把应用前的快照与铺完后的修订号交给宿主保管；退回 / 重置 / 删除当前主题
 * 时先决定布局怎么处理（可能要问用户），再调宿主，选了恢复就还原宿主带回的备份。
 */
import type { ThemeActiveState, ThemePayload } from "../../../generated/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { logger } from "../../../platform/log";
import { themeApi } from "../api/themeApi";
import {
  applyThemeWorkspace,
  decideLayoutRestore,
  exportWorkspaceJson,
  restoreLayoutBackup,
} from "./themeLayoutActions";
import { THEME_TRIAL_MS, useUserThemeStore } from "../store/userThemeStore";

const THEME_PACKAGE_EXTENSION = "sdt";

let loadGeneration = 0;
let trialTimer: ReturnType<typeof setTimeout> | null = null;

export function themeErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return String(error);
}

/** 重新读当前生效主题；并发时只认最后一次。返回读到的数据。 */
export async function loadActiveTheme(): Promise<ThemePayload | null> {
  const generation = ++loadGeneration;
  try {
    const payload = await themeApi.load(null);
    if (generation === loadGeneration) useUserThemeStore.getState().setPayload(payload);
    return payload;
  } catch (error) {
    logger.warn("load active theme failed", error);
    if (generation === loadGeneration) useUserThemeStore.getState().setPayload(null);
    return null;
  }
}

export async function refreshThemeLibrary(): Promise<void> {
  try {
    useUserThemeStore.getState().setLibrary(await themeApi.list());
  } catch (error) {
    logger.warn("list themes failed", error);
    useUserThemeStore.getState().setError(themeErrorMessage(error));
  }
}

function clearTrialTimer(): void {
  if (trialTimer !== null) clearTimeout(trialTimer);
  trialTimer = null;
}

async function run<T>(busyKey: string, task: () => Promise<T>): Promise<T | null> {
  const store = useUserThemeStore.getState();
  if (store.busy) return null;
  store.setBusy(busyKey);
  store.setError(null);
  try {
    return await task();
  } catch (error) {
    logger.warn(`theme action ${busyKey} failed`, error);
    useUserThemeStore.getState().setError(themeErrorMessage(error));
    return null;
  } finally {
    useUserThemeStore.getState().setBusy(null);
  }
}

export interface ApplyThemeOptions {
  /** 试用条上显示的名字。 */
  name: string;
  /** 主题带面板摆放且用户选择一并应用。 */
  applyLayout: boolean;
  /** 对比度有未通过项（导入审阅时算出）。 */
  lowContrast?: boolean;
}

/** 应用主题并开始 15 秒试用；返回宿主的新状态，失败返回 null。 */
export async function applyTheme(
  themeId: string,
  { name, applyLayout, lowContrast = false }: ApplyThemeOptions,
): Promise<ThemeActiveState | null> {
  return run(themeId, async () => {
    const layout = applyLayout ? await applyThemeWorkspace(themeId) : null;
    let state: ThemeActiveState;
    try {
      state = await themeApi.apply(
        themeId,
        !!layout?.applied,
        layout?.backup ?? null,
        layout?.revision ?? null,
      );
    } catch (error) {
      layout?.rollback();
      throw error;
    }
    useUserThemeStore.getState().setActive(state);
    startTrial({ themeId, name, lowContrast });
    void loadActiveTheme();
    void refreshThemeLibrary();
    return state;
  });
}

function startTrial({
  themeId,
  name,
  lowContrast,
}: {
  themeId: string;
  name: string;
  lowContrast: boolean;
}): void {
  clearTrialTimer();
  useUserThemeStore
    .getState()
    .setTrial({ themeId, name, lowContrast, expiresAtMs: Date.now() + THEME_TRIAL_MS });
  trialTimer = setTimeout(() => {
    trialTimer = null;
    const trial = useUserThemeStore.getState().trial;
    if (trial?.themeId === themeId) void revertTheme({ auto: true });
  }, THEME_TRIAL_MS);
}

/** 试用期内点「保留」。 */
export function keepTheme(): void {
  clearTrialTimer();
  useUserThemeStore.getState().setTrial(null);
}

/**
 * 退回上一个主题（试用到期或手动撤回）。`auto` 是试用到期：布局不问，直接恢复。
 * 用户在布局询问里取消时什么都不做，返回 null。
 */
export async function revertTheme({
  auto = false,
}: { auto?: boolean } = {}): Promise<ThemeActiveState | null> {
  clearTrialTimer();
  useUserThemeStore.getState().setTrial(null);
  return run("revert", async () => {
    const choice = await decideLayoutRestore("revert", auto);
    if (!choice) return null;
    const state = await themeApi.revert();
    useUserThemeStore.getState().setActive(state);
    restoreLayoutBackup(state, choice);
    void loadActiveTheme();
    void refreshThemeLibrary();
    return state;
  });
}

/** 回到官方明暗主题。 */
export async function resetTheme(): Promise<ThemeActiveState | null> {
  clearTrialTimer();
  useUserThemeStore.getState().setTrial(null);
  return run("reset", async () => {
    const choice = await decideLayoutRestore("reset");
    if (!choice) return null;
    const state = await themeApi.reset();
    useUserThemeStore.getState().setActive(state);
    restoreLayoutBackup(state, choice);
    void loadActiveTheme();
    void refreshThemeLibrary();
    return state;
  });
}

export async function deleteTheme(themeId: string): Promise<boolean> {
  const result = await run(themeId, async () => {
    const isActive = useUserThemeStore.getState().payload?.themeId === themeId;
    const choice = isActive ? await decideLayoutRestore("delete") : "keep";
    if (!choice) return false;
    if (useUserThemeStore.getState().trial?.themeId === themeId) {
      clearTrialTimer();
      useUserThemeStore.getState().setTrial(null);
    }
    const state = await themeApi.remove(themeId);
    if (state) {
      useUserThemeStore.getState().setActive(state);
      restoreLayoutBackup(state, choice);
      void loadActiveTheme();
    }
    await refreshThemeLibrary();
    return true;
  });
  return result === true;
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, " ").trim();
  return cleaned || "theme";
}

/** 选保存位置并导出；`includeLayout` 时带上当前面板布局。用户取消返回 null。 */
export async function exportTheme(
  themeId: string,
  name: string,
  dialogTitle: string,
  includeLayout = false,
): Promise<string | null> {
  const outputPath = await pickSaveFilePath({
    title: dialogTitle,
    defaultPath: `${safeFileName(name)}.${THEME_PACKAGE_EXTENSION}`,
    filters: [{ name: dialogTitle, extensions: [THEME_PACKAGE_EXTENSION] }],
  });
  if (!outputPath) return null;
  const workspace = includeLayout ? exportWorkspaceJson() : null;
  const result = await run(themeId, () => themeApi.export(themeId, outputPath, workspace));
  return result?.path ?? null;
}

/** 测试用：清掉模块级计时器与并发计数。 */
export function resetThemeActionsForTest(): void {
  clearTrialTimer();
  loadGeneration = 0;
}
