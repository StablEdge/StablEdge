import type { OfficeReference } from "../../entities/chat";
import { logger } from "../../platform/log";
import { openWith } from "../../features/open-with/openWith";

/** Office 引用 chip：按「打开方式」设置打开所引用的文档（默认应用内）。 */
export function revealOfficeReference(ref: OfficeReference): void {
  const path =
    ref.pathMode === "workspace_relative" && ref.workspaceRoot
      ? `${ref.workspaceRoot.replace(/[\\/]+$/, "")}\\${ref.path.replace(/^[\\/]+/, "")}`
      : ref.path;
  if (!path) return;
  void openWith({ path, source: "officeChip" }).catch((error: unknown) =>
    logger.warn("[office-ref] 打开失败", path, error),
  );
}
