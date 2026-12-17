/**
 * `chat.chip_drag` 的入参形状检查。只查类型与形状：包裹字段的长度上限与清洗由宿主 resolve 时
 * 裁决（超限拒绝、不截断），这里不洗、不截。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import type { PluginChipDropRequest } from "../../../platform/chatDropTargets";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import { PLUGIN_CHIP_DRAG_PHASE, type PluginChipDragPhase } from "./constants";

const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;
const PHASES: readonly string[] = Object.values(PLUGIN_CHIP_DRAG_PHASE);

type Params = Record<string, unknown>;
export type FramePoint = { x: number; y: number };
export type ChipOverrides = NonNullable<PluginChipDropRequest["overrides"]>;

export interface ChipDragStartParams {
  dragId: string;
  chipId: string;
  overrides: ChipOverrides | undefined;
  point: FramePoint;
}

function invalid(message: string): Error {
  return bridgeError(INVALID_REQUEST, message);
}

function isPhase(value: unknown): value is PluginChipDragPhase {
  return typeof value === "string" && PHASES.includes(value);
}

export function phaseOf(params: Params): PluginChipDragPhase {
  if (!isPhase(params.phase)) throw invalid("phase must be one of start, move, end, cancel");
  return params.phase;
}

export function dragIdOf(params: Params): string {
  const value = params.drag_id;
  if (typeof value !== "string" || value.length === 0) {
    throw invalid("drag_id must be a non-empty string");
  }
  return value;
}

export function framePointOf(params: Params): FramePoint {
  const { x, y } = params;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    throw invalid("x and y must be finite numbers");
  }
  return { x, y };
}

function optionalString(params: Params, field: string): string | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  return value;
}

function optionalFiles(params: Params): string[] | undefined {
  const value = params.files;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
    throw invalid("files must be an array of strings");
  }
  return [...value];
}

function overridesOf(params: Params): ChipOverrides | undefined {
  const fields: ChipOverrides = {
    label: optionalString(params, "label"),
    ref: optionalString(params, "ref"),
    text: optionalString(params, "text"),
    files: optionalFiles(params),
  };
  const present = Object.entries(fields).filter(([, value]) => value !== undefined);
  return present.length > 0 ? (Object.fromEntries(present) as ChipOverrides) : undefined;
}

export function startParamsOf(params: Params): ChipDragStartParams {
  const chipId = params.chip;
  if (typeof chipId !== "string" || chipId.length === 0) {
    throw invalid("chip must be a non-empty string");
  }
  return {
    dragId: dragIdOf(params),
    chipId,
    overrides: overridesOf(params),
    point: framePointOf(params),
  };
}
