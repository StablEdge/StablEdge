/**
 * 专注设定在宿主 `focus.db` 里的样子，以及对它的写入。
 *
 * 所有写入排成一队按顺序发：草稿对话改挂到真实对话时，先前排着的草稿保存不能晚于改挂落地，
 * 否则草稿那行会被写回来。
 */
import { captureAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { FocusPromptVersion } from "../../generated/commands";
import type { FocusConfig } from "./focusConfig";
import { DEFAULT_TERMINAL_RULES, parseTerminalRules, parseTerminalTargets } from "./focusTerminals";
import { parseRemoteConfig } from "./focusRemote";
import { parseFileTargets } from "./focusFiles";

export type { FocusPromptVersion };

/** 存进 `config_json` 的部分：草稿单独一列，不在这里。 */
export type StoredFocusConfig = Omit<FocusConfig, "draftPrompt">;

let queue: Promise<unknown> = Promise.resolve();

export function enqueueFocusWrite<T>(write: () => Promise<T>): Promise<T> {
  const run = queue.then(write);
  queue = run.catch(() => undefined);
  return run;
}

export function focusConfigJson(config: FocusConfig): string {
  const stored: StoredFocusConfig = {
    targets: config.targets,
    systemPrompt: config.systemPrompt,
    regions: config.regions ?? {},
    terminals: config.terminals ?? [],
    terminalRules: config.terminalRules ?? DEFAULT_TERMINAL_RULES,
    files: config.files ?? [],
    ...(config.remote ? { remote: config.remote } : {}),
  };
  return JSON.stringify(stored);
}

export function parseFocusConfig(json: string): StoredFocusConfig | null {
  try {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<StoredFocusConfig>;
    if (!Array.isArray(raw.targets)) return null;
    return {
      targets: raw.targets,
      systemPrompt: typeof raw.systemPrompt === "string" ? raw.systemPrompt : "",
      regions: raw.regions && typeof raw.regions === "object" ? raw.regions : {},
      terminals: parseTerminalTargets(raw.terminals),
      terminalRules: parseTerminalRules(raw.terminalRules),
      files: parseFileTargets(raw.files),
      remote: parseRemoteConfig(raw.remote),
    };
  } catch {
    return null;
  }
}

/** 开始专注时记一版；与该对话最近一版相同时宿主返回 `null`。 */
export async function recordFocusVersion(
  threadKey: string,
  config: FocusConfig,
): Promise<FocusPromptVersion | null> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return null;
  try {
    return await enqueueFocusWrite(() =>
      invokeCmd(CMD.FOCUS_VERSION_RECORD, {
        threadKey,
        prompt: config.systemPrompt,
        configJson: focusConfigJson(config),
        scopeToken,
      }),
    );
  } catch (error) {
    logger.warn("focus version record failed:", error);
    return null;
  }
}

/** 草稿对话首次发送后，把宿主里草稿的设定与版本改挂到真实对话。 */
export function moveFocusThread(fromThreadKey: string, toThreadKey: string): void {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  void enqueueFocusWrite(() =>
    invokeCmd(CMD.FOCUS_CONFIG_MOVE, { fromThreadKey, toThreadKey, scopeToken }),
  ).catch((error) => logger.warn("focus config move failed:", error));
}
