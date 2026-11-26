# 图片日历 · 固件 1.5.35

图片日历的大红色日期使用 SimHei 黑体，星期行上移 2 像素并使用黑底白字，底部节气名为红色。「今日」和倒计时使用黑色。适用于 DA14585 五触点 250 × 122 黑白红墨水屏。

[打开蓝牙升级控制台](https://jasonydg.github.io/elink-web/?v=1.1.36) · [下载 OTA 升级包](../../firmware/elink-bwr-1.5.35.elink-update.json) · [查看 250 × 122 固件预览](https://jasonydg.github.io/elink-web/page-photo-calendar.png?v=1.5.35)

日期素材取自 SimHei 在选定模拟页上的 01–31 原尺寸输出。固件与在线图片日历共用这些日期像素。星期黑条覆盖 x=174..249、y=58..77，白字起点为 (185,60)。

将 `overlay/` 覆盖到 1.5.34 源码后，运行 `python source/firmware/build.py --version 1.5.35 --output build/firmware-1.5.35`。固件标识为 `d920c87b`，应用 SHA-256 为 `8b1b20d56eebb5646212d28f3f6516a44b3decf6ed8020e39e6d1a621fdce7e5`。
