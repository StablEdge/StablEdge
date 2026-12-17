import { createContext, useContext } from "react";

/**
 * 团队页插画的样式主题：角色五官和办公室物件的颜色、线宽都从这里取，组件里不写死。
 * 以后用户自己设计样式，只需要给一份 `StudioThemePatch`（可以只写想改的几项），
 * 经 `resolveStudioTheme` 合并到默认主题上；类型不对的值会被丢掉、用默认值。
 */
const DEFAULT_FACE_STYLE = {
  ink: "#1C1C1C",
  white: "#FFFFFF",
  tongue: "#F0483E",
  sweat: "#8FD3FF",
  spark: "#FFC61F",
  fish: "#FF9F43",
  fishFin: "#E5533D",
  water: "#1EA7FF",
  /** 五官的线宽（角色画布 100×100 下）。 */
  lineWidth: 3.5,
  /** 办公室里角色外圈的粗描边。 */
  outlineWidth: 8,
  /** 五官相对形状自带位置的放大倍数。 */
  featureScale: 1.3,
  /** 胳膊腿黑线的粗细、圆球手的半径。 */
  limbWidth: 4.5,
  handRadius: 6.5,
  box: "#D9A86C",
};

const DEFAULT_OFFICE_COLORS = {
  ink: "#1C1C1C",
  pipe: "#4A4F55",
  floor: "#F3ECD6",
  desk: "#2F5D8C",
  chair: "#2B2F33",
  metal: "#4A4F55",
  monitor: "#2B2F33",
  screenOff: "#3A4047",
  screenOn: "#F3ECD6",
  screenQueued: "#FFD84D",
  code: "#2F5D8C",
  progress: "#3BA55C",
  cup: "#3BA55C",
  paper: "#C9C3B6",
  red: "#E5533D",
  box: "#D9A86C",
  crown: "#FFC61F",
  leaf: "#3BA55C",
  leadWall: "#FFE7A3",
  glass: "#DCEFFA",
  shine: "#FFFFFF",
  wood: "#B8794A",
  woodDark: "#8A5634",
  leather: "#8C3B2E",
  gold: "#FFC61F",
  door: "#E5533D",
  daylight: "#FFF4C2",
  exitSign: "#3BA55C",
  mat: "#7A5A8C",
  sky: "#9FD4F5",
  cloud: "#FFFFFF",
  water: "#4FB6F0",
  sand: "#F3D9A0",
  fish: "#FF9F43",
  pantryWall: "#F7EBD3",
  tile: "#FFFFFF",
  city: "#6F86A3",
  cityLight: "#FFD84D",
  tread: "#E8C49A",
  info: "#1EA7FF",
  infoSoft: "#E3F4FF",
  warning: "#F5A524",
  terminal: "#1C1C1C",
  terminalText: "#7EE08A",
  terminalDim: "#CFD8DC",
  diffDel: "#FFD9D3",
  diffAdd: "#D6F2DC",
  canvas: "#FFB8D9",
  canvasHill: "#9B5FD3",
};

const DEFAULT_OFFICE_STYLE = {
  colors: DEFAULT_OFFICE_COLORS,
  /** 全场景统一的黑线粗细（场景画布单位）：物件描边、角色外圈、胳膊腿都用它。 */
  outlineWidth: 3,
};

export type FaceStyle = typeof DEFAULT_FACE_STYLE;
export type OfficeColors = typeof DEFAULT_OFFICE_COLORS;
export type OfficeStyle = typeof DEFAULT_OFFICE_STYLE;

export interface StudioTheme {
  id: string;
  face: FaceStyle;
  office: OfficeStyle;
}

export interface StudioThemePatch {
  id?: string;
  face?: Partial<FaceStyle>;
  office?: {
    colors?: Partial<OfficeColors>;
    outlineWidth?: number;
  };
}

export const DEFAULT_STUDIO_THEME: StudioTheme = {
  id: "flat-comic",
  face: DEFAULT_FACE_STYLE,
  office: DEFAULT_OFFICE_STYLE,
};

/** 只接受和默认值同类型的字段，其余忽略。 */
function mergeFlat<T extends Record<string, string | number>>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== "object") return base;
  const result = { ...base };
  for (const key of Object.keys(base) as (keyof T)[]) {
    const value = (patch as Record<keyof T, unknown>)[key];
    if (typeof value === typeof base[key]) result[key] = value as T[keyof T];
  }
  return result;
}

export function resolveStudioTheme(
  patch: StudioThemePatch | undefined,
  base: StudioTheme = DEFAULT_STUDIO_THEME,
): StudioTheme {
  if (!patch) return base;
  const office = patch.office;
  return {
    id: typeof patch.id === "string" ? patch.id : base.id,
    face: mergeFlat(base.face, patch.face),
    office: {
      colors: mergeFlat(base.office.colors, office?.colors),
      outlineWidth: mergeFlat(
        { outlineWidth: base.office.outlineWidth },
        { outlineWidth: office?.outlineWidth },
      ).outlineWidth,
    },
  };
}

const StudioThemeContext = createContext<StudioTheme>(DEFAULT_STUDIO_THEME);

/** 包住团队页即可换整套插画样式；不包就用默认主题。 */
export const StudioThemeProvider = StudioThemeContext.Provider;

export function useStudioTheme(): StudioTheme {
  return useContext(StudioThemeContext);
}

/** 办公室物件常用的颜色和统一描边。 */
export function useOfficePaint() {
  const { office } = useStudioTheme();
  return {
    color: office.colors,
    outline: {
      stroke: office.colors.ink,
      strokeWidth: office.outlineWidth,
      strokeLinejoin: "round",
      strokeLinecap: "round",
    } as const,
  };
}
