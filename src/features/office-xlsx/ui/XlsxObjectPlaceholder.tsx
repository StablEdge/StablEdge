/**
 * 画不了的浮动对象占位框（附录 A.5）：虚线框 + 名称 / 标题 + 「暂不能在这里显示 X」。
 * 用于 unsupported（EMF / WMF / SmartArt / OLE / 表单控件 / 外部链接图片…）、group、画不了的图表类型，
 * 以及图片太大或加载失败。框的大小就是对象外框，文字放不下时截断。
 */
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type {
  XlsxObjectKind,
  XlsxSheetObject,
  XlsxUnsupportedWhat,
} from "../../../generated/commands";

const KIND_KEY: Record<XlsxObjectKind, string> = {
  chart: "office.xlsxCanvas.object.kind.chart",
  picture: "office.xlsxCanvas.object.kind.picture",
  shape: "office.xlsxCanvas.object.kind.shape",
  textbox: "office.xlsxCanvas.object.kind.textbox",
  group: "office.xlsxCanvas.object.kind.group",
  unsupported: "office.xlsxCanvas.object.kind.unsupported",
};

const WHAT_KEY: Record<XlsxUnsupportedWhat, string> = {
  emf: "office.xlsxCanvas.object.what.emf",
  wmf: "office.xlsxCanvas.object.what.wmf",
  smartArt: "office.xlsxCanvas.object.what.smartArt",
  ole: "office.xlsxCanvas.object.what.ole",
  formControl: "office.xlsxCanvas.object.what.formControl",
  externalImage: "office.xlsxCanvas.object.what.externalImage",
  other: "office.xlsxCanvas.object.what.other",
};

export type XlsxPlaceholderText = { title: string | null; hint: string };

/** 占位框上的两行字。reason 给了就用它当第二行（图片太大、加载失败）。 */
export function placeholderText(
  object: XlsxSheetObject,
  t: TFunction,
  reason?: string,
): XlsxPlaceholderText {
  const chart = object.chart;
  const unsupportedChart = chart && "unsupportedKind" in chart ? chart : null;
  const title = (unsupportedChart?.title ?? object.name) || null;
  if (reason) return { title, hint: reason };
  let what: string;
  if (object.kind === "unsupported") {
    what = t(WHAT_KEY[object.unsupported?.what ?? "other"]);
  } else if (unsupportedChart) {
    what = t("office.xlsxCanvas.object.chartType", { type: unsupportedChart.unsupportedKind });
  } else {
    what = t(KIND_KEY[object.kind]);
  }
  return { title, hint: t("office.xlsxCanvas.object.cantShow", { what }) };
}

export function XlsxObjectPlaceholder({
  object,
  reason,
}: {
  object: XlsxSheetObject;
  /** 已翻译好的原因（图片太大、加载失败），不给就按对象类型说。 */
  reason?: string;
}) {
  const { t } = useTranslation("editor");
  const { title, hint } = placeholderText(object, t, reason);
  return (
    <div
      role="img"
      aria-label={[title, object.altText, hint].filter(Boolean).join(" · ")}
      className="flex h-full w-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-sm border border-dashed border-line-strong bg-surface-elevated/90 px-2 text-center text-caption text-fg-muted"
    >
      {title ? (
        <span className="max-w-full truncate font-medium text-fg-secondary">{title}</span>
      ) : null}
      <span className="max-w-full truncate">{hint}</span>
    </div>
  );
}
