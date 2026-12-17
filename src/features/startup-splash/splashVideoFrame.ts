/**
 * 启动画面视频的 requestVideoFrameCallback：同一时刻最多挂一个请求，不再要帧时（退回画线、
 * 进流光、卸载）必须 `stop()`。视频停了或撤了 src 后，挂着的回调永远等不到新帧，WebKitGTK
 * 会为它每帧安排一次渲染更新、却什么也不画，应用空闲时也按屏幕刷新率空转（Linux 空闲 9% 底数，
 * 12-09 笔记本实测定位：空白页里造一个这样的视频就复现，`cancelVideoFrameCallback` 后消失）。
 */
export type VideoFrameMeta = { mediaTime: number };
type VideoFrameCallback = (now: number, meta: VideoFrameMeta) => void;
type RvfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: VideoFrameCallback) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function supportsVideoFrames(video: HTMLVideoElement): boolean {
  return typeof (video as RvfcVideo).requestVideoFrameCallback === "function";
}

export class VideoFrameRequest {
  /** 还没回调的请求句柄；0 表示没有挂着的。 */
  private handle = 0;

  constructor(private readonly video: HTMLVideoElement) {}

  /** 要下一帧；之前挂着的先撤掉。 */
  ask(callback: VideoFrameCallback): void {
    this.stop();
    const video = this.video as RvfcVideo;
    this.handle =
      video.requestVideoFrameCallback?.((now, meta) => {
        this.handle = 0;
        callback(now, meta);
      }) ?? 0;
  }

  stop(): void {
    if (!this.handle) return;
    (this.video as RvfcVideo).cancelVideoFrameCallback?.(this.handle);
    this.handle = 0;
  }
}
