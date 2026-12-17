import { knowledgeBasePathsEqual, withKnowledgeBaseSuffix } from "../../platform/dialog";

/**
 * 向导最终落库的知识库路径。
 *
 * 宿主给的默认值（0.4.5 起是账号目录下的 `<user_root>/KnowledgeBase`）原样保存，不补
 * `StablEdge/KnowledgeBase`：补了会变成 `<user_root>/KnowledgeBase/StablEdge/KnowledgeBase`，
 * 既不是账号默认路径，也会被宿主当成外置目录拒绝创建。用户自己选或输入的根目录照旧补全。
 */
export function resolveOnboardingKbPath(kbPath: string, hostDefault: string | undefined): string {
  if (hostDefault && knowledgeBasePathsEqual(kbPath, hostDefault)) return hostDefault;
  return withKnowledgeBaseSuffix(kbPath);
}
