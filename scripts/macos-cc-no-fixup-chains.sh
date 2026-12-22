#!/bin/sh
# macOS 专属（保护清单 §50 / §53）：交叉编译时 cargo 不把 RUSTFLAGS 传给本机产物（proc-macro、build script），
# release.mjs 把本机 triple 的 linker 指到这里，链接时补 -no_fixup_chains（绕过 Xcode 27 链接器弄坏 proc-macro dylib）。
exec cc "$@" -Wl,-no_fixup_chains
