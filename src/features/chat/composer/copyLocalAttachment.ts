/**
 * 把本地文件拷进对话附件目录（`chat_attachment_copy_local`），桌面拖入 / 选择文件与手机传入共用。
 *
 * 宿主按账号作用域 token 校验写入（Q161⑧）：账号切换后旧窗口的拷贝会被拒，
 * 不会把文件写进新账号的对话目录。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { requireAccountScopeToken } from "../../../platform/accountScope";

export async function copyLocalAttachment(
  originalPath: string,
  originalName: string,
  threadId: string,
) {
  return invokeCmd(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
    originalPath,
    originalName,
    threadId,
    scopeToken: requireAccountScopeToken(),
  });
}
