import { useLayoutEffect, useRef, useState } from "react";
import { HANDLE_IDS, handlePositions, placeSizeLabel, type Rect, type Size } from "./geometry";
import { HANDLE_SIZE_CSS_PX, SIZE_LABEL_GAP_CSS_PX } from "./constants";

const MASK_CLASS = "pointer-events-none absolute bg-scrim";

export interface SelectionFrameProps {
  /** 选区（CSS 像素）；null 表示还没框。 */
  selection: Rect | null;
  /** 尺寸文字（物理像素宽高）。 */
  sizeText: string | null;
  showHandles: boolean;
  /** 别的屏已认领：整屏再压暗一层。 */
  inactive: boolean;
}

/** 选区四周的压暗：没有选区时整屏压暗，有选区时只压选区外的四块。 */
function Mask({ selection }: { selection: Rect | null }) {
  if (!selection) return <div className={`${MASK_CLASS} inset-0`} />;
  const { x, y, width, height } = selection;
  return (
    <>
      <div className={`${MASK_CLASS} inset-x-0 top-0`} style={{ height: y }} />
      <div className={`${MASK_CLASS} inset-x-0 bottom-0`} style={{ top: y + height }} />
      <div className={`${MASK_CLASS} left-0`} style={{ top: y, width: x, height }} />
      <div className={`${MASK_CLASS} right-0`} style={{ top: y, left: x + width, height }} />
    </>
  );
}

function SizeLabel({ selection, text }: { selection: Rect; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setSize((prev) =>
      prev.width === rect.width && prev.height === rect.height
        ? prev
        : { width: rect.width, height: rect.height },
    );
  }, [text]);
  const position = placeSizeLabel(selection, size, SIZE_LABEL_GAP_CSS_PX);
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute z-10 whitespace-nowrap rounded bg-scrim-soft px-1.5 py-0.5 text-micro tabular-nums text-on-scrim"
      style={{ left: position.x, top: position.y }}
    >
      {text}
    </div>
  );
}

/** 压暗、选区描边、8 个手柄与尺寸标签。全部不接指针事件，命中由舞台按几何计算。 */
export function SelectionFrame({
  selection,
  sizeText,
  showHandles,
  inactive,
}: SelectionFrameProps) {
  const handles = selection ? handlePositions(selection) : null;
  return (
    <>
      <Mask selection={selection} />
      {inactive && <div className={`${MASK_CLASS} inset-0`} />}
      {selection && (
        <div
          className="pointer-events-none absolute ring-1 ring-brand"
          style={{
            left: selection.x,
            top: selection.y,
            width: selection.width,
            height: selection.height,
          }}
        />
      )}
      {showHandles &&
        handles &&
        HANDLE_IDS.map((id) => (
          <span
            key={id}
            data-handle={id}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-sm border border-brand bg-on-scrim"
            style={{
              left: handles[id].x,
              top: handles[id].y,
              width: HANDLE_SIZE_CSS_PX,
              height: HANDLE_SIZE_CSS_PX,
            }}
          />
        ))}
      {selection && sizeText && <SizeLabel selection={selection} text={sizeText} />}
    </>
  );
}
