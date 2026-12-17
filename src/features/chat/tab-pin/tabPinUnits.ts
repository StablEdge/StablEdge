/**
 * 把主从关系交给前置排序：标签组里的从对话随主对话整组前置，自己不能单独前置。
 * 以副作用模块注册（store 不反向依赖 features），对话标签栏和右键菜单引入即生效。
 */
import { registerPinUnitResolver } from "../../../stores/chatActions/tabPinOrder";
import { masterOf } from "../master-slave/threadLinkModel";
import { useThreadLinkStore } from "../master-slave/threadLinkStore";

registerPinUnitResolver((id) => masterOf(useThreadLinkStore.getState().groups, id));
