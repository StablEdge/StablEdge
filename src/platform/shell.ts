/**
 * 统一的 Tauri 系统 shell 封装。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §7.4：**禁止前端组件内直接 `import ... from '@tauri-apps/plugin-shell'`**，
 *   一律经 `src/platform/*` 收敛。本文件是目标收敛点，与
 *   `invoke.ts` / `listen.ts` / `emit.ts` / `dialog.ts` 同位——业务文件只
 *   应从 `src/platform/{invoke,listen,emit,dialog,shell}.ts` 引用，不应
 *   直连 `@tauri-apps/*`。
 *
 * 当前 capability 端授权（`src-tauri/capabilities/default.json`）仅允许
 * `shell:allow-open`：本文件因此只暴露"打开外部 URL / 文件路径"一种能力，
 * **不**暴露 `Command.create()` / `Child.spawn()` 等子进程类 API。新增任何
 * 新能力前必须先在 capability 与 §3.1 限定中显式登记。
 *
 * P6-2a 收口范围：
 * - 取代 `src/components/Chat/markdownConfig.ts` 内 `shellOpen(href)`
 *   的 `@tauri-apps/plugin-shell` 直引；
 * - 不变更 capability / CSP（`shell:allow-open` 已经是最小授权，
 *   `tauri.conf.json` 的 CSP 不涉及 shell directive）。
 */
import { open as tauriShellOpen } from "@tauri-apps/plugin-shell";

/**
 * 用宿主默认外部应用打开外部 URL 或本地路径。
 *
 * - 失败时抛错；调用方应自行降级（例如 `window.open(href, "_blank")`）。
 * - 成功时无返回值。
 */
export async function openExternal(target: string): Promise<void> {
  await tauriShellOpen(target);
}
