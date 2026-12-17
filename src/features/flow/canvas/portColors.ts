import type { DataType } from "../../../types/workflow";

export const HANDLE_CLASS =
  "!w-3 !h-3 !rounded-full !border-2 !border-white dark:!border-zinc-900 shadow-sm opacity-80 group-hover:opacity-100";

export const PORT_BG: Record<DataType, string> = {
  text: "!bg-blue-400",
  number: "!bg-sky-400",
  boolean: "!bg-cyan-400",
  object: "!bg-indigo-400",
  image: "!bg-purple-400",
  video: "!bg-green-400",
  audio: "!bg-orange-400",
  file: "!bg-teal-400",
  list: "!bg-pink-400",
  any: "!bg-gray-400",
  trigger: "!bg-gray-300",
};

export const EDGE_STROKE: Record<DataType, string> = {
  text: "#60a5fa",
  number: "#38bdf8",
  boolean: "#22d3ee",
  object: "#818cf8",
  image: "#a78bfa",
  video: "#34d399",
  audio: "#fb923c",
  file: "#2dd4bf",
  list: "#f472b6",
  any: "#9ca3af",
  trigger: "#d1d5db",
};
