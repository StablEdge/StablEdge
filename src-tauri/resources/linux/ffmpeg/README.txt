StablEdge bundled FFmpeg / StablEdge 随附的 FFmpeg
==================================================

[English]

This folder contains ffmpeg, a minimal audio-only build of FFmpeg 9.0.2
(https://ffmpeg.org) with libopus 1.6.1 (https://opus-codec.org). StablEdge
uses it only to convert the sound of local audio/video files before speech
recognition ("Transcribe media" tool).

License
  FFmpeg is licensed under the GNU Lesser General Public License version 2.1
  or later (LGPL-2.1-or-later). See COPYING.LGPLv2.1 and FFMPEG-LICENSE.md.
  libopus is licensed under the BSD 3-Clause license. See OPUS-COPYING.
  This build was configured WITHOUT --enable-gpl, --enable-nonfree and
  --enable-version3. The FFmpeg and libopus source code was not modified.
  libopus is linked statically; the C library (glibc) is linked dynamically
  and is the one installed on your system.

Build details
  build-info.txt records the exact versions, the SHA-256 of the upstream
  source archives, the full configure line, the compiler version, the
  shared libraries the program needs and the SHA-256 of ffmpeg.

Source code
  The corresponding source code (upstream archives, build script and build
  record) is published as stabledge-ffmpeg-9.0.2-linux-src.tar next to the
  StablEdge packages on the official download page. FFmpeg and libopus
  sources are also available from https://ffmpeg.org/download.html and
  https://opus-codec.org/downloads/.

Replacing ffmpeg
  You may replace ffmpeg in this folder with your own build (the folder is
  owned by root, so this needs administrator rights). It must support the
  file and pipe protocols, the segment and ogg/flac/wav muxers, the
  libopus/flac/pcm_s16le encoders, and the aresample and volumedetect
  filters.

[中文]

本文件夹里的 ffmpeg 是 FFmpeg 9.0.2（https://ffmpeg.org）的精简版，只处理音频，
编入了 libopus 1.6.1（https://opus-codec.org）。StablEdge 只用它在语音识别前转换本机
音视频文件里的声音（「音视频转文字」工具）。

许可
  FFmpeg 按 GNU 宽通用公共许可证 2.1 版或更高版本（LGPL-2.1-or-later）授权，
  见 COPYING.LGPLv2.1 和 FFMPEG-LICENSE.md。libopus 按 BSD 三条款许可授权，见 OPUS-COPYING。
  编译时没有开启 --enable-gpl、--enable-nonfree、--enable-version3，没有修改 FFmpeg 和
  libopus 的源码。libopus 是静态编入的；C 运行库（glibc）是动态链接的，用的是你系统里
  装的那一份。

构建记录
  build-info.txt 记有确切版本、上游源码包的 SHA-256、完整的 configure 行、编译器版本、
  程序依赖的动态库，以及 ffmpeg 的 SHA-256。

源码获取
  对应源码（上游源码包、编译脚本、构建记录）打包为 stabledge-ffmpeg-9.0.2-linux-src.tar，
  放在官网下载页与安装包同一处。也可以从 https://ffmpeg.org/download.html 和
  https://opus-codec.org/downloads/ 获取 FFmpeg 和 libopus 的源码。

替换 ffmpeg
  你可以用自己编译的 ffmpeg 替换本文件夹里的同名文件（文件夹属主是 root，需要管理员
  权限）。替换版需要支持 file、pipe 协议，segment、ogg、flac、wav 封装，libopus、flac、
  pcm_s16le 编码器，以及 aresample、volumedetect 滤镜。
