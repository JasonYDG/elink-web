# 固件 1.5.33 · 中文点阵与图片日历

适用机型为 DA14585 五触点、250 × 122 黑白红墨水屏。打开[在线控制台](https://jasonydg.github.io/elink-web/?v=1.1.34)，连接目标屏幕，在「蓝牙固件升级」中加载在线固件 1.5.33，核对目标后确认升级。[下载同一份 OTA 升级包](../../firmware/elink-bwr-1.5.33.elink-update.json)

左图为 1.5.32，右图为 1.5.33。这两帧来自固件模拟运行时的画面缓冲区，按整数倍放大。左侧图片逐像素相同。右侧普通四字农历使用 18 像素字格，闰月五字使用 12 像素字格。星期、节气及倒计时使用同一套点阵风格。

![图片日历新旧对照](photo-calendar-comparison.png)

时钟、月历、任务与提醒的中文同步更新，大字日历的「月」「日」也使用统一字形。API 专用页面继续接收推送端生成的画面。

固件标识为 `5a4fe0a1`。构建验证包含两次 OTA 包逐字节相同、图片日历右栏与固件一致，以及八种大字日历样式和配色在闰年 366 天的 2,928 帧。实屏显影待验收。

将 `overlay/` 覆盖到 1.5.31 项目后运行 `python source/firmware/build.py --version 1.5.33 --output build/firmware-1.5.33`。字库包含文泉驿点阵宋体原始 BDF、生成工具和[许可证](overlay/source/fonts/WenQuanYi-LICENSE.txt)。
