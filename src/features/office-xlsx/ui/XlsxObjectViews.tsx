/**
 * 单个浮动对象的内容（附录 A.5），都按表格逻辑像素（zoom = 1）画，缩放由外层 XlsxCanvasObjectLayer 统一做。
 * - 图片：经 data/mediaCache 的 useXlsxMedia 取（会话一份 LRU，64 MB 上限，显示中的不淘汰），按 crop 裁；
 *   扩展名不是浏览器能画的格式（EMF / WMF / TIFF…）不取字节直接画占位，太大、画不了或失败也画占位。
 * - 图表：能画的 kind 用共用的 XlsxChartCard，画不了的画占位。
 * - 形状 / 文本框：填充、描边、段落文字。矩形 / 圆角 / 椭圆用 CSS 边框；三角、四向箭头、矩形标注、
 *   直线和连接线用 SVG 路径（xlsxShapeGeometry）；别的预设形状仍按矩形画。
 * - group / unsupported：占位框（group 由批 4 展开绘制）。
 */
import { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type {
  XlsxCrop,
  XlsxShapeInfo,
  XlsxShapeParagraph,
  XlsxSheetObject,
} from "../../../generated/commands";
import { useXlsxMedia, type XlsxMediaState } from "../data/mediaCache";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import { XLSX_CHART_DRAWABLE_KINDS } from "./xlsxChartPlots";
import { XlsxChartCard } from "./XlsxChartSvg";
import { XlsxObjectPlaceholder } from "./XlsxObjectPlaceholder";
import { svgShapePath, svgStroke } from "./xlsxShapeGeometry";

const PT_TO_PX = 96 / 72;
const DEFAULT_TEXT_PT = 11;
const ALIGN: Record<XlsxShapeParagraph["align"], CSSProperties["textAlign"]> = {
  l: "left",
  ctr: "center",
  r: "right",
};

/** 裁剪：图片按「去掉四边后剩下的部分正好铺满外框」放大并平移。 */
export function cropStyle(crop: XlsxCrop, width: number, height: number): CSSProperties {
  const keepW = Math.max(1 - crop.l - crop.r, 0.01);
  const keepH = Math.max(1 - crop.t - crop.b, 0.01);
  const imgW = width / keepW;
  const imgH = height / keepH;
  return {
    position: "absolute",
    width: imgW,
    height: imgH,
    left: -crop.l * imgW,
    top: -crop.t * imgH,
    maxWidth: "none",
  };
}

/** 浏览器 <img> 能画的扩展名；别的（emf / wmf / tif…）不取字节。真正的格式仍以 mediaCache 按 mime 判为准。 */
const DRAWABLE_EXT: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "jpe",
  "gif",
  "bmp",
  "webp",
  "svg",
]);

export function mediaExtension(mediaId: string): string {
  const name = mediaId.slice(mediaId.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isDrawableMediaId(mediaId: string): boolean {
  return DRAWABLE_EXT.has(mediaExtension(mediaId));
}

/** 图片画不了时占位框第二行的词条：EMF / WMF 说格式，其余说「图片」。 */
export function undrawableWhatKey(mediaId: string, mime: string | null): string {
  const ext = mediaExtension(mediaId);
  if (ext === "emf" || ext === "emz" || mime === "image/x-emf" || mime === "image/emf") {
    return "office.xlsxCanvas.object.what.emf";
  }
  if (ext === "wmf" || ext === "wmz" || mime === "image/x-wmf" || mime === "image/wmf") {
    return "office.xlsxCanvas.object.what.wmf";
  }
  return "office.xlsxCanvas.object.kind.picture";
}

function PictureView({
  object,
  session,
  width,
  height,
}: {
  object: XlsxSheetObject;
  session: XlsxSessionHandle;
  width: number;
  height: number;
}) {
  const { t } = useTranslation("editor");
  const picture = object.picture!;
  const drawable = isDrawableMediaId(picture.mediaId);
  const fetched = useXlsxMedia(session, drawable ? picture.mediaId : null);
  const media: XlsxMediaState = drawable ? fetched : { status: "undrawable", mime: null };
  if (media.status === "loading") return <div className="h-full w-full bg-surface-muted/40" />;
  if (media.status !== "ready") {
    const reason =
      media.status === "tooLarge"
        ? t("office.xlsxCanvas.object.tooLarge")
        : media.status === "undrawable"
          ? t("office.xlsxCanvas.object.cantShow", {
              what: t(undrawableWhatKey(picture.mediaId, media.mime)),
            })
          : t("office.xlsxCanvas.object.loadFailed");
    return <XlsxObjectPlaceholder object={object} reason={reason} />;
  }
  return (
    <div className="relative h-full w-full overflow-hidden">
      <img
        src={media.url}
        alt={object.altText ?? object.name}
        draggable={false}
        style={cropStyle(picture.crop, width, height)}
      />
    </div>
  );
}

export function shapeBoxStyle(shape: XlsxShapeInfo, width: number, height: number): CSSProperties {
  const line = shape.line;
  const radius =
    shape.preset === "ellipse"
      ? "50%"
      : shape.preset === "roundRect"
        ? Math.min(width, height) * 0.16
        : 0;
  return {
    background: shape.fill ?? "transparent",
    border: line
      ? `${Math.max(line.widthPx, 0.5)}px ${line.dash && line.dash !== "solid" ? "dashed" : "solid"} ${line.color ?? "transparent"}`
      : undefined,
    borderRadius: radius,
  };
}

function ShapeView({
  object,
  width,
  height,
}: {
  object: XlsxSheetObject;
  width: number;
  height: number;
}) {
  const shape = object.shape;
  if (!shape) return <XlsxObjectPlaceholder object={object} />;
  const textbox = object.kind === "textbox";
  const path = svgShapePath(shape.preset, width, height);
  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden px-1.5 py-1 ${textbox ? "justify-start" : "justify-center"}`}
      style={path ? undefined : shapeBoxStyle(shape, width, height)}
    >
      {path ? (
        <svg
          className="pointer-events-none absolute inset-0"
          width={width}
          height={height}
          overflow="visible"
          aria-hidden
        >
          <path
            d={path.d}
            transform={path.transform}
            fill={path.open || !shape.fill ? "none" : shape.fill}
            {...svgStroke(shape.line, path.open)}
          />
        </svg>
      ) : null}
      {(shape.text?.paragraphs ?? []).map((paragraph, pi) => (
        <p
          key={pi}
          className="relative m-0 leading-tight"
          style={{ textAlign: ALIGN[paragraph.align] }}
        >
          {paragraph.runs.map((run, ri) => (
            <span
              key={ri}
              style={{
                fontSize: (run.sizePt ?? DEFAULT_TEXT_PT) * PT_TO_PX,
                fontWeight: run.bold ? 700 : undefined,
                fontStyle: run.italic ? "italic" : undefined,
                color: run.color ?? "#000000",
              }}
            >
              {run.text}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** 一个对象的内容，铺满 width × height（逻辑像素）。memo：滚动、选中变化时对象层重渲染，内容不跟着重画。 */
export const XlsxObjectView = memo(function XlsxObjectView({
  object,
  session,
  width,
  height,
}: {
  object: XlsxSheetObject;
  session: XlsxSessionHandle;
  width: number;
  height: number;
}) {
  const chart = object.chart;
  switch (object.kind) {
    case "picture":
      return object.picture ? (
        <PictureView object={object} session={session} width={width} height={height} />
      ) : (
        <XlsxObjectPlaceholder object={object} />
      );
    case "chart":
      return chart &&
        !("unsupportedKind" in chart) &&
        XLSX_CHART_DRAWABLE_KINDS.includes(chart.kind) ? (
        <XlsxChartCard chart={chart} width={width} height={height} className="bg-white" />
      ) : (
        <XlsxObjectPlaceholder object={object} />
      );
    case "shape":
    case "textbox":
      return <ShapeView object={object} width={width} height={height} />;
    default:
      return <XlsxObjectPlaceholder object={object} />;
  }
});
