import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import colorMixFallback from "./postcss/colorMixFallback.mjs";

export default {
  // 顺序有意义：colorMixFallback 必须在 tailwindcss / autoprefixer 之后，
  // 才能看到 Tailwind 生成的全部 color-mix 声明（macOS 12 / Safari 15.4 兼容）。
  plugins: [tailwindcss(), autoprefixer(), colorMixFallback()],
};
