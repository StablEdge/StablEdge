/**
 * 插入图片的执行流程（界面无关，按钮组件调它）：校验 → 读原始尺寸和字节 → 算锚点 → runOps。
 * 返回要给用户看的提示；runOps 失败由批 2 在编辑栏提示，这里不重复（notice = null）。
 * 插入成功后像 Excel 一样选中新图：回包不带对象 id，按插入前后布局里的对象比对找出新的那个
 * （插图放 z 序最上，取最后一个）；布局取不到或比不出来就不选，不影响插入结果。
 */
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxRunOps } from "./gridBridge";
import {
  bytesToBase64,
  checkImageFile,
  imageNameOf,
  insertImageOp,
  XLSX_IMAGE_ACCEPT,
  XLSX_IMAGE_MAX_MB,
} from "./insertImage";

export const XLSX_INSERT_IMAGE_NOTICE = {
  TYPE: "office.xlsxPolish.image.errorType",
  SIZE: "office.xlsxPolish.image.errorSize",
  READ: "office.xlsxPolish.image.errorRead",
  NOT_READY: "office.xlsxPolish.image.notReady",
} as const;

export type XlsxInsertImageNotice = {
  key: (typeof XLSX_INSERT_IMAGE_NOTICE)[keyof typeof XLSX_INSERT_IMAGE_NOTICE];
  params?: Record<string, number>;
};
export type XlsxInsertImageOutcome =
  | { ok: true }
  | { ok: false; notice: XlsxInsertImageNotice | null };

export type XlsxInsertImageDeps = {
  api: XlsxGridApi | null;
  sheetId: string;
  active: { r: number; c: number };
  zoom: number;
  runOps?: XlsxRunOps;
  /** 插入后选中新图要读布局；不传就不选。 */
  session?: Pick<XlsxSessionHandle, "layout">;
  /** 读图片原始尺寸；默认用 createImageBitmap（测试里替换）。 */
  measure?: (file: Blob) => Promise<{ w: number; h: number }>;
};

const fail = (notice: XlsxInsertImageNotice | null): XlsxInsertImageOutcome => ({
  ok: false,
  notice,
});

async function measureBitmap(file: Blob): Promise<{ w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    return { w: bitmap.width, h: bitmap.height };
  } finally {
    bitmap.close();
  }
}

async function objectIds(deps: XlsxInsertImageDeps): Promise<string[] | null> {
  if (!deps.session) return null;
  try {
    const layout = await deps.session.layout(deps.sheetId);
    return (layout.objects ?? []).map((object) => object.id);
  } catch {
    return null;
  }
}

/** 选中新插的图；用户已切到别的表时不动。 */
async function selectInserted(deps: XlsxInsertImageDeps, before: readonly string[] | null) {
  if (!before) return;
  const after = await objectIds(deps);
  const known = new Set(before);
  const added = after?.filter((id) => !known.has(id)).at(-1);
  const api = deps.api;
  if (!added || !api || api.sheetId !== deps.sheetId) return;
  api.dispatch({ type: "selectObject", objectId: added });
}

/** 可视区（扣掉表头和冻结区）换成 100% 缩放下的逻辑像素；拿不到根元素时不限制。 */
function visibleLogicalSize(api: XlsxGridApi, zoom: number, natural: { w: number; h: number }) {
  const root = api.rootElement();
  if (!root || zoom <= 0) return natural;
  const origin = api.bodyOrigin();
  return {
    w: Math.max(1, (root.clientWidth - origin.x) / zoom),
    h: Math.max(1, (root.clientHeight - origin.y) / zoom),
  };
}

export async function insertImageFile(
  file: File,
  deps: XlsxInsertImageDeps,
): Promise<XlsxInsertImageOutcome> {
  const check = checkImageFile(file);
  if (!check.ok) {
    return check.reason === "size"
      ? fail({ key: XLSX_INSERT_IMAGE_NOTICE.SIZE, params: { mb: XLSX_IMAGE_MAX_MB } })
      : fail({ key: XLSX_INSERT_IMAGE_NOTICE.TYPE });
  }
  const axes = deps.api?.axes() ?? null;
  if (!deps.api || !axes || !deps.runOps) return fail({ key: XLSX_INSERT_IMAGE_NOTICE.NOT_READY });
  let natural: { w: number; h: number };
  let bytes: Uint8Array;
  try {
    natural = await (deps.measure ?? measureBitmap)(file);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return fail({ key: XLSX_INSERT_IMAGE_NOTICE.READ });
  }
  if (natural.w <= 0 || natural.h <= 0) return fail({ key: XLSX_INSERT_IMAGE_NOTICE.READ });
  const op = insertImageOp({
    sheetId: deps.sheetId,
    active: deps.active,
    natural,
    maxPx: visibleLogicalSize(deps.api, deps.zoom, natural),
    axes,
    mediaBase64: bytesToBase64(bytes),
    mime: check.mime,
    name: imageNameOf(file.name),
  });
  const before = await objectIds(deps);
  try {
    await deps.runOps([op]);
  } catch {
    return fail(null);
  }
  await selectInserted(deps, before);
  return { ok: true };
}

/** 打开系统文件选择框（不挂在 DOM 上：菜单项点击后菜单会卸载，选完文件仍要能回调）。 */
export function pickImageFile(onFile: (file: File) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = XLSX_IMAGE_ACCEPT;
  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      if (file) onFile(file);
    },
    { once: true },
  );
  input.click();
}
