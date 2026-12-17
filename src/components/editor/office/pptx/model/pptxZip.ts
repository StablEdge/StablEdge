import { DEFAULT_SLIDE_HEIGHT_EMU, DEFAULT_SLIDE_WIDTH_EMU } from "../constants";
import { intAttr } from "./pptxOoxmlStyle";

const SLIDE_XML_RE = /^ppt\/slides\/slide(\d+)\.xml$/;

export function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("invalid data url");
  const raw = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes.buffer;
}

export function parseSlideSize(xml: string): { width: number; height: number } {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const sldSz = doc.getElementsByTagName("p:sldSz").item(0);
  return {
    width: intAttr(sldSz, "cx") ?? DEFAULT_SLIDE_WIDTH_EMU,
    height: intAttr(sldSz, "cy") ?? DEFAULT_SLIDE_HEIGHT_EMU,
  };
}

export function sortSlideNames(names: string[]): string[] {
  return names
    .filter((name) => SLIDE_XML_RE.test(name))
    .sort((a, b) => {
      const ai = Number(SLIDE_XML_RE.exec(a)?.[1] ?? 0);
      const bi = Number(SLIDE_XML_RE.exec(b)?.[1] ?? 0);
      return ai - bi;
    });
}
