import { CloudOpenDialog } from "./CloudOpenDialog";
import { HandlerPicker } from "./HandlerPicker";
import { PluginEditorLeaveConfirm } from "../plugin-editors/PluginEditorLeaveConfirm";
import { PluginEditorPrompt } from "../plugin-editors/PluginEditorPrompt";

/**
 * 打开方式的全局弹框（「选择其他应用…」、云盘下载后打开、用插件打开？、离开未保存的插件标签），
 * 应用里只挂一次。
 */
export function OpenWithHost() {
  return (
    <>
      <HandlerPicker />
      <PluginEditorPrompt />
      <PluginEditorLeaveConfirm />
      <CloudOpenDialog />
    </>
  );
}
