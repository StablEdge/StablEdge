// IOKit 里存在、但不在公开头文件里的两个电源设置函数（IOPMLibPrivate.h）。
// `pmset disablesleep` 走的就是它们；只有 root 能写。编译助手时用 -import-objc-header 引入。
#pragma once

#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOReturn.h>

CF_RETURNS_RETAINED CFDictionaryRef IOPMCopySystemPowerSettings(void);
IOReturn IOPMSetSystemPowerSetting(CFStringRef key, CFTypeRef value);
