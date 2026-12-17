import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 300;

/**
 * `React.lazy` 的抗抖动封装。
 *
 * 背景（2026-07 编辑器渲染失败）：懒加载 chunk（如 Monaco）在 dev server
 * 重启 / 网络抖动的瞬间首次挂载会 `Failed to fetch dynamically imported
 * module`；`React.lazy` 会**永久缓存**这次 rejection，此后每次渲染都复现
 * 同一错误，直到整窗 reload。这里在单次 lazy 解析内做指数退避重试，吃掉
 * 瞬时失败；持续失败仍上抛给错误边界。
 */
// 与 `React.lazy` 的官方签名保持一致（`ComponentType<any>`），否则泛型
// 无法双向兼容 class / function 组件。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt += 1) {
      try {
        return await factory();
      } catch (error) {
        lastError = error;
        if (attempt < RETRY_ATTEMPTS) {
          await new Promise((resolve) =>
            setTimeout(resolve, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)),
          );
        }
      }
    }
    throw lastError;
  });
}
