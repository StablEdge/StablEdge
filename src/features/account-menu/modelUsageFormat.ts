/** 分模型色点 / 额度条分段的配色，按模型顺序轮换；不用黄色，免得和额度不足的提醒色混淆。 */
const MODEL_SEGMENT_CLASS = [
  "bg-brand-500",
  "bg-info",
  "bg-success",
  "bg-brand-200",
  "bg-brand-300",
  "bg-brand-700",
] as const;

export function modelSegmentClass(index: number): string {
  return MODEL_SEGMENT_CLASS[index % MODEL_SEGMENT_CLASS.length];
}

export function interpolateLabel(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? "");
}
