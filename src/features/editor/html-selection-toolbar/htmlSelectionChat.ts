/**
 * 「引用到对话」：选中的文字 → 写进对话输入框的内容。
 *
 * 找得到源码行号（按选区公共祖先元素反查）时落成文件 + 行号的代码引用 chip（与编辑器复制同款），
 * 后面跟选中文字的引用块：祖先元素可能比选区大得多，引用块指明到底是哪几个字；
 * 找不到（脚本页的提示元素不在宿主手里、源文本拿不到、反查失败、云端预览没有文件路径）时，
 * 退回「文件名 + 引用块文字」。页面文字只当引用内容，不做任何解读。
 */
import { buildCodeReference } from "../../../components/Chat/chatInput/codeReference";
import { languageForPath } from "../../../components/editor/languageMap";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { ComposerPart } from "../../chat/composerContent";
import { locateSourceLineRange, type SourceContext } from "../html-annotations/sourceLines";
import { quoteLines } from "../markdown-annotations/annotationChat";
import type { HtmlSelectionSnapshot } from "./frameSelection";

const PATH_SEPARATOR = /[\\/]/;

function baseName(path: string): string {
  return path.split(PATH_SEPARATOR).pop() ?? path;
}

export async function htmlSelectionToChatContent(
  snapshot: HtmlSelectionSnapshot,
  file: string,
  context: SourceContext,
): Promise<ComposerPart[]> {
  const range = file ? await locateSourceLineRange(snapshot.anchor.hint, context) : null;
  const quote = quoteLines(snapshot.text);
  if (range) {
    const ref = buildCodeReference({
      absPath: file,
      startLine: range.startLine,
      endLine: range.endLine,
      text: range.text,
      languageId: languageForPath(file),
      workspaceRoot: useWorkspaceStore.getState().state?.active_workspace?.path ?? null,
    });
    return [
      { kind: "codeRef", ref },
      { kind: "text", text: `\n${quote}` },
    ];
  }
  const text = file ? `${baseName(file)}\n${quote}` : quote;
  return [{ kind: "text", text }];
}
