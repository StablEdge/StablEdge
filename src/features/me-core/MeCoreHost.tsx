import { useEffect } from "react";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import {
  ME_CORE_STATE,
  coreState,
  installMeCoreStatusSync,
  useMeCoreStatusStore,
} from "./meCoreStatusStore";
import { MeCoreStatusNotice } from "./MeCoreStatusNotice";

/**
 * StablEdge Me 在外壳里常驻的部分：核心状态同步，加一条右上角提示——只在核心停下时出现。
 * 「还没有可用模型」不在这里提示：对话输入框上方的提示条和模型选择器里各有一个「去添加」入口，
 * 右上角再常驻一条会在每一页都挡着。首次配置里「接入模型」被跳过时不再自动跳模型页（用户
 * 12-12 定可跳过），只靠顶部「模型」按钮的提示点和输入框的提示条引导。团队版不渲染。
 */
export function MeCoreHost() {
  useEffect(() => (BUILD_CAPS.LOCAL_MODEL_CORE ? installMeCoreStatusSync() : undefined), []);
  return BUILD_CAPS.LOCAL_MODEL_CORE ? <MeCoreCorner /> : null;
}

function MeCoreCorner() {
  const failed = useMeCoreStatusStore((s) => coreState(s.status) === ME_CORE_STATE.FAILED);
  if (!failed) return null;
  return (
    <div
      className="pointer-events-auto fixed right-4 top-14 z-50 max-w-sm"
      data-testid="me-core-corner"
    >
      <MeCoreStatusNotice className="" />
    </div>
  );
}
