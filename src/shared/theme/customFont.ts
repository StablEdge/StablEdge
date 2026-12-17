import { CMD } from "../../platform/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { invokeCmd } from "../../platform/invoke";
import { dataUrlToBytes, parseFontFace, readFontFamilyLabel } from "./fontFileLabel";

/** 固定族名。界面不依赖字体文件自己声明的内部名字。 */
export const CUSTOM_FONT_FACE = "StablEdgeCustom";

export const CUSTOM_FONT_STACK = `"${CUSTOM_FONT_FACE}", system-ui, sans-serif`;

let installed: FontFace[] = [];

async function installFaces(
  faces: Array<{ dataUrl: string; sourceName: string }>,
): Promise<string> {
  const parsed = faces.map((face) => ({
    ...face,
    bytes: dataUrlToBytes(face.dataUrl),
  }));
  const label = readFontFamilyLabel(parsed);
  if (typeof FontFace === "undefined" || typeof document === "undefined") return label;

  const next: FontFace[] = [];
  for (const face of parsed) {
    const described = parseFontFace(face.bytes);
    const font = new FontFace(CUSTOM_FONT_FACE, `url("${face.dataUrl}")`, {
      weight: described.weight,
      style: described.style,
    });
    await font.load();
    next.push(font);
  }
  for (const font of installed) document.fonts.delete(font);
  for (const font of next) document.fonts.add(font);
  installed = next;
  return label;
}

/** 换账号或字体文件已不在时调用，免得上一个账号的字形还留在页面上。 */
export function uninstallCustomFontFaces(): void {
  if (typeof document === "undefined") return;
  for (const font of installed) document.fonts.delete(font);
  installed = [];
}

/** 把选中的字体家族存进账号目录，并装进当前页面。返回家族名。 */
export async function importCustomFontFile(sourcePaths: string[]): Promise<string> {
  const stored = await invokeCmd(CMD.UI_FONT_IMPORT, {
    sourcePaths,
    scopeToken: requireAccountScopeToken(),
  });
  return installFaces(stored.faces);
}

/** 读回当前账号目录里的字体家族。没有文件或读失败时返回空，并卸掉页面上的旧字形。 */
export async function reloadStoredCustomFont(): Promise<string | null> {
  try {
    const stored = await invokeCmd(CMD.UI_FONT_LOAD);
    if (!stored || stored.faces.length === 0) {
      uninstallCustomFontFaces();
      return null;
    }
    return await installFaces(stored.faces);
  } catch {
    uninstallCustomFontFaces();
    return null;
  }
}
