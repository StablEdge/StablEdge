/**
 * 二维码画图（宿主 `qr_code_render_svg`）。返回可内联的 SVG：码点是 `currentColor`，
 * 放进 `QR_PAPER_CLASS` 白纸纸面里显示，深浅主题都扫得出来。
 */
import { CMD } from "./commands";
import { invokeCmd } from "./invoke";

export function renderQrSvg(content: string): Promise<string> {
  return invokeCmd(CMD.QR_CODE_RENDER_SVG, { content });
}
