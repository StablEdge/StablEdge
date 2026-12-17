import type { StartFieldDef } from "../../../types/workflow";

export function initialStartInputValues(fields: StartFieldDef[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field.id, field.defaultValue ?? ""]));
}

export function startFieldIsValid(field: StartFieldDef, value: unknown): boolean {
  if (!field.required) return true;
  if (field.type === "checkbox") return value === true;
  if (field.type === "number") return value !== "" && Number.isFinite(Number(value));
  return String(value ?? "").trim().length > 0;
}
