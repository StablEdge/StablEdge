/**
 * 编辑框里公式引用的彩色字（批 4）：批 2 的编辑框把自己的字设成透明、把本组件垫在下面，
 * 字体、字号、内边距、换行由外层容器给（和编辑框一致），这里只按引用切段上色，颜色和表格上的引用框同序。
 * 不是公式时原样输出，读屏忽略（真正的文字在编辑框里）。
 */
import { formulaRefColorVar } from "./formulaRefTokens";
import { formulaTextSegments } from "./formulaRefOverlay";

export function XlsxFormulaUnderlay({ text }: { text: string }) {
  return (
    <span aria-hidden="true" className="whitespace-pre-wrap break-words">
      {formulaTextSegments(text).map((segment, index) =>
        segment.colorIndex === null ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <span
            key={index}
            data-ref-color={segment.colorIndex}
            style={{ color: formulaRefColorVar(segment.colorIndex) }}
          >
            {segment.text}
          </span>
        ),
      )}
    </span>
  );
}
