import { useTranslation } from "react-i18next";
import type { OpenFence } from "../../features/chat/render-window/streamingMarkdownBlocks";
import { countCodeLines, fenceDisplayName } from "./codeFenceName";
import { ShimmerStatusLine } from "./chatCards/ShimmerStatusLine";

/**
 * 流式中未闭合的代码块不渲染正文，只显示一行"正在编写 <文件名>"与已写行数，
 * 围栏闭合后整块一次性高亮出现：没有逐行重排和重复分词，也不会在半截语法处断开。
 */
export function StreamingCodeIndicator({ fence }: { fence: OpenFence }) {
  const { t } = useTranslation("chat");
  const { file, lang } = fenceDisplayName(fence.info);
  const fallback = t("status.writingCodeFallback");
  const lines = countCodeLines(fence.body);
  return (
    <ShimmerStatusLine
      verb={t("status.writingCode")}
      name={file ?? (lang ? `${lang} ${fallback}` : fallback)}
      detail={lines > 0 ? t("status.writingCodeLines", { count: lines }) : undefined}
    />
  );
}
