/**
 * `PreviewConfirmDialog` 的确认项：除了一句话，还可以带第二行说明并分两级。
 * 告知类（如外链图片）只描边，风险类（未签名、覆盖安装等）沿用黄底加三角；
 * 字符串项与没写 tone 的项按风险类显示，其他调用方的外观不变。
 */
export const ACKNOWLEDGEMENT_TONE = {
  NOTICE: "notice",
  WARNING: "warning",
} as const;

export type AcknowledgementTone = (typeof ACKNOWLEDGEMENT_TONE)[keyof typeof ACKNOWLEDGEMENT_TONE];

export interface AcknowledgementItem {
  text: string;
  /** 确认项下方的小字说明；传数组时每项单独一行。不计入复选框的可访问名称。 */
  detail?: string | readonly string[];
  tone?: AcknowledgementTone;
}

export type AcknowledgementEntry = string | AcknowledgementItem;

export interface NormalizedAcknowledgement {
  text: string;
  details: readonly string[];
  tone: AcknowledgementTone;
}

const NO_DETAILS: readonly string[] = [];
const ITEM_SEPARATOR = "\u0000";
const DETAIL_SEPARATOR = "\u0001";

export function normalizeAcknowledgements(
  value: AcknowledgementEntry | AcknowledgementEntry[] | undefined,
): NormalizedAcknowledgement[] {
  if (value === undefined) return [];
  const entries = Array.isArray(value) ? value : [value];
  return entries.map((entry) => {
    if (typeof entry === "string") {
      return { text: entry, details: NO_DETAILS, tone: ACKNOWLEDGEMENT_TONE.WARNING };
    }
    const { detail } = entry;
    return {
      text: entry.text,
      details: detail === undefined ? NO_DETAILS : typeof detail === "string" ? [detail] : detail,
      tone: entry.tone ?? ACKNOWLEDGEMENT_TONE.WARNING,
    };
  });
}

/**
 * 勾选状态与这串 key 绑定，文案（含说明）一变旧勾选就作废。只有一句话的项算出的 key
 * 与改版前相同。
 */
export function acknowledgementsKey(items: readonly NormalizedAcknowledgement[]): string {
  return items
    .map((item) => [item.text, ...item.details].join(DETAIL_SEPARATOR))
    .join(ITEM_SEPARATOR);
}
