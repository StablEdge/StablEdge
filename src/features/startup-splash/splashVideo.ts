/**
 * 第一幕视频（G3，用户 12-01：只留 1440 一档）。盖不满窗口时（4K 屏 100% 缩放这类），
 * 调用方把四边虚化。播放中改窗口大小只重新摆位置。
 *
 * 换编码：把 `src/assets/video/` 里的文件换掉，改下面的 import。
 */
import field1440 from "../../assets/video/splash-field-1440-crf26.mp4";

export type SplashVideo = {
  /** 视频盖住的窗口宽高（CSS 像素）。 */
  readonly width: number;
  readonly height: number;
  readonly src: string;
};

export const SPLASH_VIDEO: SplashVideo = { width: 2560, height: 1440, src: field1440 };
