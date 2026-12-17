export interface ColorRGBA {
  hex: string;
  alpha: number;
}

export interface LineStyle {
  color: ColorRGBA | null;
  widthEmu: number | null;
  dash: string | null;
  cap: string | null;
}

export interface GradientStop {
  position: number;
  color: ColorRGBA;
}

export interface GradientFill {
  kind: "linear" | "radial";
  angleDeg: number | null;
  stops: GradientStop[];
}

export interface DrawingShadow {
  kind: "outer" | "inner";
  color: ColorRGBA;
  blurEmu: number;
  distanceEmu: number;
  directionDeg: number;
}

export interface GlowEffect {
  color: ColorRGBA;
  radiusEmu: number;
}

export interface SoftEdgeEffect {
  radiusEmu: number;
}

export interface EffectList {
  outerShadow: DrawingShadow | null;
  innerShadow: DrawingShadow | null;
  glow: GlowEffect | null;
  softEdge: SoftEdgeEffect | null;
}

export interface PresetGeometry {
  preset: string;
  adjustments: Record<string, number>;
}

export interface DrawingBox {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

export interface ImageCrop {
  leftPct: number;
  topPct: number;
  rightPct: number;
  bottomPct: number;
}

export interface DrawingTransform {
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
}
