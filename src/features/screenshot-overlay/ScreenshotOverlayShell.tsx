import { useRef } from "react";
import { OverlayStage } from "./OverlayStage";
import { useOverlaySession } from "./useOverlaySession";

/**
 * 截图框选窗口（label `screenshot-overlay-<session>-<index>`，每块显示器一个）。
 *
 * 宿主隐藏建窗、按显示器物理坐标铺满；这里握手后把本屏冻结帧按物理像素画到底层画布
 *（CSS 铺满视口），报 ready，宿主等全部屏 ready 后一起显示。之后的框选与标注在舞台里做。
 */
export function ScreenshotOverlayShell() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const session = useOverlaySession(canvasRef);
  const { boot, frame } = session;

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-scrim">
      <canvas
        ref={canvasRef}
        data-testid="screenshot-frame"
        className="pointer-events-none absolute inset-0 h-screen w-screen"
      />
      {boot && frame && (
        <OverlayStage
          boot={boot}
          frame={frame}
          inactive={session.inactive}
          busy={session.busy}
          commitFailed={session.commitFailed}
          onClaim={session.claim}
          onCancel={session.cancel}
          onCommit={session.commit}
        />
      )}
    </div>
  );
}
