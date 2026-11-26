# 图片日历节气配色 · 固件 1.5.34

图片日历右下角使用红色显示节气名称，旁边的「今日」或「几天后」使用黑色。直接传图、离线图库和午夜换日共用此配色。

![图片日历点阵预览](../../page-photo-calendar.png)

适用于 DA14585 五触点 250 × 122 黑白红屏，固件标识为 `fcbc43cc`。在[在线控制台](https://jasonydg.github.io/elink-web/?v=1.1.35)的「蓝牙固件升级」中加载在线固件 1.5.34。[OTA 升级包](../../firmware/elink-bwr-1.5.34.elink-update.json)

预览来自固件模拟运行的帧缓冲区。像素对比覆盖全部 24 个节气。实屏显影待验收。

将 `overlay/` 覆盖到 1.5.33 源码，运行 `python source/firmware/build.py --version 1.5.34 --output build/firmware-1.5.34`。
