import { useEffect, useRef, useState } from "react";
import {
  canTakeFocusOnHover,
  canTakeFocusOnOpen,
  focusDocumentFrame,
} from "../../../features/editor/doc-key-paging";

function pdfBlobUrl(dataUrl: string): string {
  const separator = dataUrl.indexOf(",");
  if (separator < 0) throw new Error("Invalid PDF data URL");
  const bytes = atob(dataUrl.slice(separator + 1));
  const data = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) data[index] = bytes.charCodeAt(index);
  return URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
}

/**
 * PDF 只读预览：由 WebView2 / WebKit 内置阅读器承载分页、搜索与缩放。
 * 内置阅读器只在自己有焦点时收方向键 / PageUp / Home 等，所以打开时（当前没在打字）
 * 和鼠标移入时（当前没有控件持有焦点）把焦点交给它；正在对话框里打字时绝不抢。
 */
export function PdfPreview({ dataUrl, name }: { dataUrl: string; name: string }) {
  const [src, setSrc] = useState("");
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const next = pdfBlobUrl(dataUrl);
    setSrc(next);
    return () => URL.revokeObjectURL(next);
  }, [dataUrl]);

  if (!src) return null;
  return (
    <iframe
      ref={frameRef}
      src={src}
      title={name}
      className="h-full w-full border-0 bg-surface"
      data-testid="editor-pdf-preview"
      onLoad={() => {
        if (canTakeFocusOnOpen(document.activeElement)) focusDocumentFrame(frameRef.current);
      }}
      onMouseEnter={() => {
        if (canTakeFocusOnHover(document.activeElement)) focusDocumentFrame(frameRef.current);
      }}
    />
  );
}
