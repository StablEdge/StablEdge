/**
 * **字面量**快速判定两个绝对路径是否嵌套——仅做字符串前缀比较，用于 UI 层提示
 * "明显嵌套"的快速失败路径（例如用户直接选了当前知识库的子目录）。
 *
 * **故意与宿主 `is_nested_migration` 不完全对齐**——宿主会对两侧路径走
 * `canonicalize`（解析 symlink / junction / `..`），前端浏览器侧没有文件系统 API
 * 去解这些别名，不具备做等价判定的基础。所以本函数只覆盖"裸字符串层面"的嵌套：
 *
 * - 分隔符统一为 `/`（跨平台混写归一）。
 * - 末尾 `/` 去除（保留单字符 `/`），避免 `a/b` 与 `a/b/` 漏网。
 * - Windows / macOS 默认 case-insensitive，统一 lowercase；Linux 大小写敏感会在
 *   极少数"故意同名 vs 异名只差大小写"场景下误杀，桌面端权衡可接受。
 * - `startsWith(base + "/")` component 级前缀匹配，避免 `/tmp/foo` 被当成
 *   `/tmp/foobar` 的子目录。
 *
 * **局限与约束**（UX 兜底靠宿主）：alias 路径（Windows junction / POSIX symlink /
 * `..`）即使实际上嵌套在当前知识库里，本函数也**无法识别**——这类场景由宿主
 * `storage_migrate` 在 IPC 返回时以专用码 `STORAGE_MIGRATE_TARGET_NESTED` 拒绝（判定见
 * `storage/io.rs::is_nested_migration`）。调用方的 catch 分支（`migrateErrorMessage`）
 * 按这个码显示与字面量嵌套同一类的后备文案（"别名解析后嵌套..."），保证两条命中
 * 路径给到用户的引导一致；专用码只由嵌套拒绝产生，不会把其它校验失败误归为嵌套。
 *
 * **契约摘要**：本函数输出为 true 一定是嵌套（对这一部分可信），输出为 false
 * 不保证没有嵌套；"没有嵌套"的最终真相由宿主判定。
 */
export function isNestedKbPath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, "/").toLowerCase();
    return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
  };
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return true;
  return na.startsWith(nb + "/") || nb.startsWith(na + "/");
}
