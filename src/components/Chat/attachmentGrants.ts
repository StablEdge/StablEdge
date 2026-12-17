/**
 * 发送前为附件所在目录申请会话授权（从 `useComposerHandlers` 拆出，体量治理）。
 *
 * 就地编辑：不再把附件 copy 到 in/，直接用原始绝对路径传给 agent，使其能就地
 * 读写源文件。附件可能落在活动工作区之外，发送前为其所在目录申请会话授权
 * （越权仍由 Rust 安全守卫拒绝）。chip 的 data-file-path 始终保持原始绝对路径。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import type { AttachedFile } from "./chatInput";

/** 应用托管的临时附件（粘贴图片、长文本落盘等）的 id 前缀：已在托管目录内，无需授权。 */
const MANAGED_FILE_ID_PREFIX = "tf-";

/** 为需要授权的附件申请会话授权；有需要授权的附件时，期间 `setBusy(true)`，结束复位。 */
export async function grantAttachmentPaths(
  files: readonly AttachedFile[],
  setBusy: (value: boolean) => void,
): Promise<void> {
  const needsGrant = files.filter((f) => f.path && !f.id.startsWith(MANAGED_FILE_ID_PREFIX));
  if (needsGrant.length === 0) return;
  setBusy(true);
  try {
    await Promise.all(
      needsGrant.map((f) =>
        invokeCmd(CMD.EDIT_GRANT_PATH, { path: f.path! }).catch((err) => {
          // 授权失败不阻断发送：工作区内的附件本就可访问；越权的附件由守卫拦截。
          logger.warn("edit_grant_path failed (continuing):", err);
        }),
      ),
    );
  } finally {
    setBusy(false);
  }
}
