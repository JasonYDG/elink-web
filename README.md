# ELINK Web 1.4.13

[Open the ELINK 2.13-inch console](https://jasonydg.github.io/elink-web/)

Bluetooth disconnects after three minutes of inactivity. Interacting with the page restarts the timer. Background status refreshes do not. The next device action can reconnect. Firmware updates stay connected through transfer, the planned reboot, reconnection and resource checks. A new three-minute interval starts when the operation ends.

| Display | Built-in firmware | LED channels 1, 2, 3 |
| --- | --- | --- |
| ZKC21V | 2.0.2 | Green, red, blue |
| ZKC21B | 2.0.2 | Green, red, blue |
| ZKC21S | TV 3.0.8 | Red, green, blue |

Open **TV activation** on a supported display to export a `.k3req` request. Send it to the administrator, import the returned `.k3cert` file on the same screen and confirm activation. The public console verifies the certificate and cannot issue one.

To install an offered upgrade, type `UPDATE` in uppercase. Upgrading clears the display's photos, reminders, name and settings. Opening the website leaves them intact.

For earlier builds that need the previous upgrade path, the [1.5.63 console](https://jasonydg.github.io/elink-web/legacy-1.5.63.html) retains its original firmware checks and the same three-minute timeout.

## Previous releases

## 1.5.63
This fixes photo storage interfering with name changes on ZKC21S. Flash the LED on a connected ZKC21V or ZKC21B to identify it nearby. Rename a connected display from My screens. Choose up to ten letters or digits. The name returns to its default after a restart. Four-colour displays now use ELINK-BWRY-. The weekly calendar offers Classic and Desk layouts. See Help for the update steps, battery tips, and a guide to photo calendars.

The home page enables Bluetooth controls as soon as the local workspace is ready. It loads visible page previews, opens artwork on demand and fetches thumbnails as they scroll into view. Reminder fonts load when the reminder preview is opened. A screen can connect, read its state or change pages while gallery downloads are still in progress.

Backup moves out of the header menu into a navigation tab of its own: a fifth tab beside My screens, Reminders, Images and History — the bottom bar on phones, the sidebar on desktop — holds export, import and the pre-import backup download. The header keeps only the connection status and the language switch; the home-manager self-link is gone, since the console is already the home page. The API data-sync download is no longer a banner above the screen list — inside the API page it waits behind a labelled disclosure. Selecting a four-colour screen adds a standing advisory to the clock card: four-colour panels do not suit the clock face, so the device info, image and calendar pages are suggested instead. First-visit language detection now honours any Chinese tag in the browser's language list, not just the primary one; the header's manual switch still has the final word.

Four-colour screens on firmware older than 1.5.54 follow the early console's generic path again: refresh-mode rules, pixel frames, previews and saved-image rendering stay three-colour, and the offline-gallery capability is ignored, so publishing, page switching and reminders no longer take the yellow-paper route on ZKC21B units still on 1.5.53 (the route that tripped the device's storage guard, error 5). Yellow-paper behaviour keeps running unchanged on 1.5.54 and later.

The design system's icon language now ships with the console. The four navigation tabs carry line icons from the V7 prototype — monitor, bell, photo and clock — above their labels on phones and beside them in the sidebar; the active tab keeps the prototype's indicator (a 3px bar over the tab on phones, a left rail on desktop) instead of a tinted fill. The sidebar brand gains its monitor mark and the upload dropzone its arrow icon. Layout, type scale and touch targets are unchanged.

The console now wears the approved design system: an ink-paper background (#f4f2ec) with warm-white cards and ink-black text, and a single rust-orange accent (#c2410c) reserved for primary actions, links and selected states. The dark-green sidebar and bottom bar become light paper surfaces with orange-tinted active tabs; the firmware-upgrade button takes the warning ochre, and success, danger and warning states follow the design-system green, red and ochre. Layout, type scale and touch targets are unchanged.

Screen cards collapse to the essentials: the name, the connection state with the battery level, and a **Details** disclosure holding the long web ID, firmware and board. The action row keeps **Connect** plus a **More** menu with the per-screen settings and unregister. Image uploading is one tap: tap, drop or paste a picture and the console names it from the filename, crops it to the screen with a sensible centre crop and shows a large preview right away — position fine-tuning waits under **Adjust position**, and the redundant pixel-preview button is gone because the preview updates as you type. **Save & show on screen** saves the template, selects it for publishing and jumps to the screens you picked in one step; saved-image tiles get their own **Show on screen** button, and the console remembers the last image you chose across reloads.

The console is redesigned for phones and first-time users. Navigation moves to a fixed bottom bar with four large tabs (My screens, Reminders, Images, History); base text grows to 16px and every primary button is at least 52px tall. The first-run path is now one screen deep: **Find and connect to a screen**, pick a page card, then the sticky **Show on screen** bar above the navigation. Engineering options stay available but collapse into clearly labelled sections — connection help (manual MAC, strict pixel readback), clock advanced (timezone, refresh mode, full-refresh interval), calendar advanced, reminder advanced (reminder style, LED, check cadence, duration) and firmware update. Each section remembers whether you left it open. The language selector, backup export/import and the home-manager link move into **Settings & backup** in the header. A first visit now follows the browser language: a Chinese browser opens the Chinese console, everything else opens English, and an explicit choice still wins.

Unregistering a screen can no longer deadlock on reminders that were written to it while the screen was still reachable. When a screen card still has unfinished reminders, the unregister confirmation now says the cancel command cannot reach a disconnected screen: confirming marks those reminders cancelled, stops the screen's waiting tasks and automatic update plans, and retains history; reminders already written to the screen still need to be cleared manually if it is ever reconnected. A screen with a running task stays protected, and ordinary unregistering still asks you to cancel on-screen reminders first.

Manual reconnects now retry for about seven seconds instead of three, so a Windows Bluetooth stack that tears down a stale link a little slower no longer ends in an error. When the GATT link is established but drops during the first status read, the console keeps the record, shows “screen lost · waiting for auto-reconnect”, and reconnects on its own without asking for the Bluetooth picker again. A failed manual attempt keeps its error message on the card next to the **Find and reconnect** hint.

The console retries transient Bluetooth errors during connection and service discovery. If the link still fails, choose **Find and reconnect** on the screen's card and select the screen by name. The console keeps its saved settings.

Choosing a nearby screen connects to its GATT service and reads its status in one step. The card shows connection errors and the OTA button requires a live link to the selected screen.

Screen commands reuse the selected Bluetooth device. If the browser needs permission, choose Connect on its card. A restored connection selects its screen when the selection is empty.

| Board | MCU | Display | Clock refresh |
| --- | --- | --- | --- |
| ZKC21S | DA14585 | 2.13-inch BWR | Original native partial update |
| ZKC21V | OM6626 | 2.13-inch BWR, SSD1680 | Minute strokes with extended erase |
| ZKC21B | OM6626 | 2.13-inch BWRY, JD79651 profile | Native four-colour full update |

The console selects an OTA image from the connected device's hardware identity. Converting a factory ZKC21B requires an initial board-specific ELINK wired install. The ZKC21V GR5513 hardware code is reserved. The OM6626 devices validate distinct board tags before committing a new application. Firmware 1.5.53 corrects the vertically mirrored ZKC21B display reported on 1.5.52. The four-colour driver applies the correction to every page and uploaded image. The new mapping is verified against the emulated SPI output; on-device confirmation of 1.5.53 is pending.

ZKC21B firmware 1.5.54 uses yellow behind the home model, clock date, current day in the month grid and reminder date. Photo calendars highlight the sidebar heading, and large dates have a yellow underline. The firmware and browser preview share the four-colour layouts.

Firmware 1.5.55 extends the white erase pulse on disappearing ZKC21V clock strokes from 30 to 34 frames, with a matching four-frame increase in their dark preparation. The new-stroke drive remains 20 frames. Residual ink on this panel requires optical evaluation.

## ELINK Web 1.1.50

BWR firmware **1.5.43** (ID `fdf92ee3`) is available in the Bluetooth firmware panel. Select **Load online firmware 1.5.43** to load the candidate package. It improves reminder and display refresh handling on the 250 × 122 DA14585 five-pad screen. Hardware validation is pending. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.50)

## Web 1.1.49

Firmware **1.5.41** was withdrawn in this release. Online updates were paused. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.49)

## Web 1.1.48

Device cards recommend upgrading older firmware to **1.5.41**. The OTA panel and confirmation dialog show the required uppercase confirmation `UPDATE`. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.48)

## Web 1.1.47

Firmware **1.5.41** adds full-screen reminders with white text on a red content area. The offline list wraps the nearest reminder and shows it in bold. Daily reminders update their date when they trigger. The full-screen view stays for five minutes by default. The optional LED blinks once per minute for a separate, configurable duration of up to 30 minutes. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.47)

## Web 1.1.43

Firmware **1.5.40** shares Terminus Bold across English labels and WenQuanYi Bitmap Song across Chinese labels. The monthly calendar and photo calendar share the same red day glyphs. The black month heading has an 18-pixel cap height, the week has a 14-pixel cap height, and highlighting preserves the date baseline. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.43)

## Web 1.1.42

The photo calendar now opens the image picker when no photo is selected. After selecting an image, use **Enable photo calendar** in either console language. Firmware **1.5.39** remains the online update. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.42)

## Web 1.1.41

Firmware **1.5.39** gives the English month and week headings a 22-pixel cap height and draws the red day number with the photo calendar’s native glyphs. The calendar preview follows the connected firmware version. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.41)

## Web 1.1.40

Firmware **1.5.38** adds an English clock that shows the current or next Western holiday and enlarges the week number on the monthly calendar. English calendars offer a time zone selector that defaults to European time for the Netherlands and Germany. The poetry gallery sends the complete original artwork and displays the English interpretation on its web card. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.40)

## Web 1.1.39

Firmware 1.5.37 adds English month-sidebar, split-date and desk-calendar layouts with black or red day numbers. The English monthly and photo calendars show the day, weekday, year and zodiac animal. The console fixes monthly calendar submission for both languages. [Open the console](https://jasonydg.github.io/elink-web/?v=1.1.39)

The console opens in English. Use the language selector in the header to switch to 简体中文. This browser remembers the selection. Both gallery formats include 35 designs. The 23 poetry designs use the original artwork on the screen, with complete English notes on the gallery cards. The English calendar defaults to the offline large-date layout (black digits on firmware 1.5.29+, red digits on 1.5.31+). With firmware 1.5.36, the month grid and photo-calendar sidebar use the console language when applied to a screen. Calendar albums keep that choice offline, including after a restart.

## Web 1.1.36

固件 **1.5.35** 更新了图片日历。图片日历的大红色日期使用 SimHei 黑体，星期行上移 2 像素并使用黑底白字，底部节气名为红色。[打开控制台](https://jasonydg.github.io/elink-web/?v=1.1.36) · [查看原始像素预览](https://jasonydg.github.io/elink-web/page-photo-calendar.png?v=1.5.35)

## Web 1.1.35

固件 **1.5.34** 将图片日历右下角的节气名称改为红色。「今日」和倒计时用黑色显示。[打开控制台](https://jasonydg.github.io/elink-web/?v=1.1.35) · [查看点阵预览](https://jasonydg.github.io/elink-web/page-photo-calendar.png?v=1.5.34)

## Web 1.1.34

固件 **1.5.33** 更新 250 × 122 黑白红屏的中文点阵。图片日历使用同一风格的星期、农历、节气和倒计时，月历、时钟、提醒与大字日历的中文也同步更新。[打开控制台](https://jasonydg.github.io/elink-web/?v=1.1.34) · [图片日历前后对比及升级说明](https://github.com/JasonYDG/elink-web/tree/main/firmware-updates/1.5.33)

## API 专用显示页面

在「设备与显示 → 选择显示页面」中选「API」，将它应用到装有 1.5.32 固件的屏幕。网页会释放蓝牙连接。打开 Windows 数据同步工具 v1.0.1，为同一块屏幕选择 JSON 或纯文本接口，启用同步并保存。首次推送前屏幕留白，此后显示最近收到的内容。同步工具按画面变化推送，已有配置如需重新发送相同内容，可先暂停，再启用并保存。API 模式下暂停离线提醒和轮播。

## Web 1.1.32 历史记录

「日历样式」提供六个平级选项。选择大字日历后可将日期数字设为黑色或红色。配套固件 **1.5.31** 将英文月份与星期整体居中，并支持两种配色离线换日。

[固件 OTA 升级包](firmware/elink-bwr-1.5.31.elink-update.json) · [八种上屏预览与固件验证](https://github.com/JasonYDG/elink-web/tree/main/firmware-updates/1.5.31)

## Web 1.1.31 历史记录

配套固件 **1.5.30** 将英文大字日历的星期缩写下移 10 像素。月历、图片日历（含离线图库）以及 B、D、F、英文四款大字日历均支持校时后离线换日。请在「蓝牙固件升级」加载在线固件，升级后到「日历界面」选择主题。

[打开管理网页](https://jasonydg.github.io/elink-web/?v=1.1.31) · [蓝牙 OTA 升级包](firmware/elink-bwr-1.5.30.elink-update.json) · [预览与固件验证](https://github.com/JasonYDG/elink-web/tree/main/firmware-updates/1.5.30)

## Web 1.1.30 历史记录

配套固件 **1.5.29** 新增英文大字日历。选「日历界面 → 日历主题 → 英文 · 月份与星期」，左栏显示英文月份和星期缩写，右栏只显示日期数字。校时后可断开蓝牙，设备在当地午夜换日。

[打开管理网页](https://jasonydg.github.io/elink-web/?v=1.1.30) · [蓝牙 OTA 升级包](firmware/elink-bwr-1.5.29.elink-update.json) · [预览与固件源码](https://github.com/JasonYDG/elink-web/tree/main/firmware-updates/1.5.29)

## Web 1.1.29 历史记录

配套固件 **1.5.28**（ID `9ee31968`）新增三款大字日历。打开「日历界面」，在「日历主题 → 大字日历」内选择 B 左月右日、D 红白等宽横排或 F 双页台历，应用到屏幕后即可断开蓝牙。设备在所选时区的午夜分钟回调换日，忙碌时在下一次可用的分钟回调补刷。

[打开管理网页](https://jasonydg.github.io/elink-web/?v=1.1.29) · [蓝牙 OTA 升级包](firmware/elink-bwr-1.5.28.elink-update.json) · [固件源文件与验证范围](https://github.com/JasonYDG/elink-web/tree/main/firmware-updates/1.5.28)

## Web 1.1.28 历史记录

[打开网页](https://jasonydg.github.io/elink-web/?v=1.1.28)。本次只更新网页，在线固件仍为V1.5.27 / `56958d30`，固件文件逐字节保持。已运行目标固件的设备无需为此修复重刷。

修复OTA提交后停在92%、提示GATT已断开而实际已升级的核对流程：重启期间连接、服务发现和状态读取暂时失败时，在原120秒重连窗口内继续核对。只有读到升级包的目标固件ID和能力后才恢复设置、校时；这些写操作移出重连循环，后续失联不重复执行。启动标记只提交一次，版本不符或超时仍保留结果待核对。页面会显示“等待屏幕重启并重连核对版本”。

源码与新ZIP解压环境各115项Node回归通过，覆盖连接/服务/特征发现异常、状态/能力读取、持续重启超时、目标变化，以及设置/校时后失联不重放。测试使用真实事务代码和模拟GATT，未连接或刷写实体设备；实际浏览器蓝牙时序仍待实测。

## Web1.1.27历史记录

[打开网页](https://jasonydg.github.io/elink-web/?v=1.1.27)，先使用这个新版网页，再加载在线 V1.5.27 升级包并手动确认升级。旧版本升级包仍保留。稳定 Windows 管理器不在本次更新范围。

新增提醒方式：大红字（默认）、LED短闪配普通文字、大红字加LED。大红字使用32像素真实点阵，正文最多12字，自动排两行各6字；手动换行也须每行不超过6字。超长会拒绝保存，正文留空则显示标题。已有提醒保留原方式，备份保存新选择。LED默认关闭，成功显示提醒后亮0.1秒、灭0.8秒，闪10次后关闭；需V1.5.27，旧固件在日程擦写前拒绝LED请求。策略和像素均逐字节读回验证。

液晶数字改为斜角无缝相接，各段像素归属独立，无重叠。时钟仍默认加深模式，已有平衡模式保留，保留原边框高阻和补黑/补白。未改驱动波形，不能据点阵图声称消除了实屏轮廓残影。

月历和图片日历按设备设置的当地日期换日：中午12:00不触发自动换日，午夜00:00触发；若正忙则在后续分钟补刷。手动切页、校时、提醒和图库轮播有各自的刷新条件。网页校时使用24小时字段，不把12:00当00:00。时钟依用户设置更新数字。

[V1.5.27真实250×122点阵与校验](firmware-audits/1.5.27/index.html)。图片不模拟墨水显影或残影。未使用Computer Use，未连接或刷写物理设备；光学、LED实际时序/电流和长期续航待测。

## Web1.1.25历史记录

[打开新版网页](https://jasonydg.github.io/elink-web/?v=1.1.25) · 配套边框高阻测试固件1.5.25，ID `839acaf6`。只在时钟局刷两个阶段将0x3C设为已单独授权的0xC0，完整刷新及其他界面恢复原生0x05。保留1.5.24的数字擦写、字体、布局与设置。升级由用户核对设备后手动执行。

之前LUT1全零表示源电平VSS，不能视作边框高阻；本次显式隔离边框驱动。旧红色沉积需原有完整清理，建议切回默认页后再进入时钟。长期红边效果、实际黑度仍待实屏复验；未使用Computer Use或连接物理设备。

[寄存器与真实点阵核对](firmware-audits/1.5.25/index.html) · [证据和授权范围](firmware-audits/1.5.25/REPORT.md)

## 1.5.24历史记录

单设备卡片限制为最大320px，回读画面缩略图最大250px；宽屏下保留空网格列，避免只有一台屏幕时把图片放大铺满整行。窄屏按可用宽度缩小。此缩放修复继续保留。

[打开网页](https://jasonydg.github.io/elink-web/?v=1.1.24) · 配套连续局刷对称补擦测试固件1.5.24，ID `9c096ccc`，升级仍由用户核对设备后手动执行。

1.5.24 /9c096ccc修正加深模式只补黑、没有给消失笔画对应补擦的问题：平衡擦写后按同一原生FLY参数分别补黑/补擦白；平衡模式用两次原生FAST流程轻度补偿，未改变字体粗细。未变笔画和背景使用全零LUT1；当时边框跟随LUT1，这不代表高阻，1.5.25已单独修正。两个阶段完成后才提交一次代次。没有待处理画面时，遗留空闲回调不能重启补偿。

新增连续往返数字、只消失笔画、实际原生初始化和完整RAM重装载检查。旧版额外黑/白源电平帧计数为+30/0，新版为+30/-30；这是数字指令计数，不是电荷或墨水密度模拟。实屏旧轮廓、黑度一致性和长时间效果仍待验收。原生驱动/参数、字体、布局、忙状态恢复和午夜跨日逻辑保留；未清空图库或提醒。

[1.5.24连续驱动/点阵核对](firmware-audits/1.5.24/index.html) · [实现及验证边界](windows-manager/source/docs/2026-11-15_clock-symmetric-strokes-report.md)。继续仅有平衡/加深两个选项，已有设置保持，升级由用户核对设备后执行。未使用Computer Use或物理设备连接。

## 1.5.23历史记录

1.5.23配套ID `40059a32`。时钟去掉每次全刷，仅保留平衡笔画局刷（默认）和加深笔画局刷（实验）。旧mode0迁为1，mode2和其他设置、图片、提醒保留；应用设置后设备生效。首次/换小时日期/外围变化及周期维护仍保留必要清理。新刷新方式需要1.5.23，旧固件仍执行其原过程。

两种模式先按原FAST脉冲平衡擦写变化笔画；加深模式在成功后仅对新黑笔画再执行一次原FLY黑色脉冲，不补整个数字或背景。应用重排临时发送通道，使LUT1全零（源电平VSS，并非高阻），原生扫描、初始化、供电和脉冲参数不改。字体掩模未改变；粗细、黑度和边缘是否满意待实屏复验。

网页恢复等待错误2忙状态，只读请求遇刷新先等空闲再在最多3次范围重读；切页只在确认被忙拒绝后重试，其他写入没有新增自动重放。真实无效提醒响应继续失败，并显示指令、长度与原始字节。状态回执必须对应请求槽位，不用假数据或重置图库掩盖错误。

[1.5.23局刷/跨日核对](firmware-audits/1.5.23/index.html) · [实现与验证边界](windows-manager/source/docs/2026-11-15_clock-balanced-refresh-report.md)。全程未使用Computer Use，未刷写真机。

## 1.5.22历史记录

同轮收到实屏反馈：快刷1边框发黑、快刷2变化笔画过浅。1.5.22撤销应用追加的扫描缩窗与边框0覆盖，保留原生初始化和笔画遮罩，未改波形/电压。此恢复仍待实屏复验。网页新设置默认全刷，两种快刷为实验重测；旧设置保持，请先手动切全刷。像素遮罩一致不能证明显影正确。

1.5.22修复原生计时器在中午与午夜都传0x80，导致日历中午额外重绘的问题。月历/图片日历自动按日期变化刷新，手动重绘和同日换图保留。时钟与日历共用所选时区：默认当前手机/电脑本地时间；荷兰选项按荷兰午夜。时钟更新频率不影响日历跨日逻辑。网页校时仍用24小时制，午夜为0、中午为12。

[原生午夜/中午核对](firmware-audits/1.5.22/index.html)提供编译分钟入口执行记录与原始250×122画面。真实设备过夜未验收；以下1.5.21字形审计继续有效，字体资产逐字节保持。

1.5.21的两种时钟快刷模式均比较上次成功显示的分钟与新分钟，只驱动异或后变化的笔画，保留原生FLY/FAST波形及周期全刷。未变笔画、数字字腔和空白背景不驱动；BUSY失败不提交参考。旧固件继续原刷新行为。

月历取消星期实色带，周末保留红字；4/5/6行日期统一12点字格、11点墨迹，六行用13点行距。2026年5月/8月为周日首列的六行实例；周一首列时2026年11月也需要六行。90个原生18px汉字统一为Unifont16骨架并保留笔画/字腔，27个节气字形保持上一版。图片日期从低分辨率四倍放大改用原生Terminus32点阵骨架，红色日期的0采用同字库O形，保留开放字腔。所有原始字库未修改。

[笔画差分与90字核对](firmware-audits/1.5.21/stroke/index.html)包含真实SPI遮罩诊断及编译字形表；[24节气三种界面](firmware-audits/1.5.21/index.html)包含72张交付应用的250×122原始模拟帧。诊断表明确区分于设备页面，均不代替实屏光学验收。

1.5.20完整检查24节气、27个汉字：采用原生16点Unifont骨架，并在保留全部原笔画、分离笔段和字内留白的条件下增重，修复对角点接触的细笔；雪沿用已核对的原生点阵。密字内部保留必要的单点细节，不统一叠粗。所有主笔都有加厚区域。液晶数字改为四点平端面、一点圆角，继续保持笔段连续，字号、字宽和刷新窗口不变。

[24节气原始点阵核对](firmware-audits/1.5.20/index.html)包含三种界面、72张真实应用250×122帧及27字逐字表；没有浏览器绘字、缩放或平滑。

1.5.19收紧液晶数字接头，所有0–9都是连续笔形，0/8保留开放字腔，段宽与原50×66网格、字宽和分钟刷新窗口保持。18px“雪”字采用专用点阵微调，分开四个雨点，并在下方三横之间留一行空白；其他汉字与字号保持1.5.18。原始字体文件未修改，固定字形微调记录在fonts/text-fonts.json。已存画面中的“雪”需重新保存下发才会更新。

1.5.18按原生250×122点阵修正三处文字问题：首页ELINK改用Terminus Bold，实际字高20→24点，与红色版本号底边对齐；原生时钟改用固定七段液晶数字位图；电量文字下移2点，与电池图标上下边缘一致。18px中文在原墨迹框内补强横笔，午、年、六等长横至少2点高；18px数字采用Fusion Pixel原始5×8墨迹整数放大2倍，8天后不再使用窄长数字。日历日期继续保留1.5.17的12点字高与2点字间留白。

全部来自固定点阵，无浏览器字体、矢量字形或抗锯齿。LCD按50×66网格的固定像素段生成并冻结为设备字表，分钟刷新窗口与所有字宽保持。中文增重限制在原字框，日/月和数字8字腔检查保留。旧图片、图库和日程不会被升级主动清空；已保存公告/提醒中的像素，重新保存下发后才采用新18px字形。

1.5.16针对实拍中细笔画断裂的问题，更新默认页、时钟、月历、图片日历、提醒汇总和新生成公告/会议/日程模板的字库。英文与数字改用原生 Terminus Bold BDF 点阵；常用汉字使用较粗的 Fusion Pixel 网格，18px字号从12px原始网格放大到16×17后水平增重1点，其他字符保留Unifont覆盖。组合字形表称为 ELINK Screen Bold，全部预先冻结为黑白位图，不调用浏览器字体或矢量描边。

1.5.16中12/14/15/18px原生字表的墨迹量比1.5.15增加49.6%/36.8%/25.9%/61.1%；测试保证数字及原生常用汉字的竖向笔画至少2点宽，并核对0、8、日、月等内部留白。不是所有笔段都变为2点高，个别符号和斜笔仍有单点细节。其中44px图片日期和较大模板字形在1.5.18继续保持原始字节；66px原生时钟已按新要求改为七段液晶样式。

网页预览、提醒元数据和设备字表同源。单页原始PNG均为250×122，固件包同时附8000字节点阵与校验；网页中的缩略显示不等同实体墨水屏显影。本版尚未进行实屏光学或真手机蓝牙验收，不使用Computer Use。

已有公告/提醒画面和汇总标题中的已存像素，需在新版网页重新保存并下发才能更新相应字形；旧模板再次编辑保存后使用新字库。升级不会主动清空已有图片、图库或提醒。导入照片里的文字保留原图。

原始字体文件未修改，来源和SHA256见 `fonts/text-fonts.json`；许可见 `fonts/Terminus-OFL.txt`、`fonts/FusionPixel-OFL.txt`、`fonts/Unifont-LICENSE.txt`。常规字库仍覆盖约3.70万/5.70万个字符，64px通用时钟只含数字及冒号，缺字明确报错。使用随源码提供的字体和固定Pillow环境，在仓库根目录运行 `python tools/build-text-fonts.py` 可重建。

## 1.1.12 历史说明

公告、会议、日程、时钟模板，以及提醒画面、汇总标题和电量文字，现在直接读取固定点阵字库，不再调用浏览器 `FontFace`、`fillText` 或 `measureText`。点阵由现有后端按原生字号生成，保留基线、字宽、12px 中文 Fusion Pixel 和 14/18px Noto Medium 规则；预览与实际发送共用同一份像素数据。菜单、按钮继续使用系统字体。

字库按实际需要的字号加载并缓存，逐文件校验 SHA256；加载失败或缺字会明确报错。每个常规字号覆盖原字体中的约 3.09 万个 Unicode 字符（含其支持的扩展汉字）；64px 仅用于时钟数字和冒号。12px 原 Fusion 文件中两个超高的竖排假名符号 U+3031/U+3032 不提供，不使用系统字体替代。图片日历字形表、已有图片、已保存的模板像素和固件保持原样；旧模板再次编辑保存或新建提醒时使用新字库。

重建字库和主机像素对照样本：在仓库根目录运行 `python tools/build-text-fonts.py`，使用 `windows-manager/source/backend/requirements.txt` 中固定的 Pillow 版本及随源码提供的字体。产物、来源和校验值见 `fonts/text-fonts.json`，点阵格式为 `ELF1`：12 字节头（标识、字号、字形数），随后每字 9 字节索引（Unicode 码点、相对像素区偏移、字宽），最后为每行按高位优先打包的黑白像素。

## 1.1.11 历史说明

内置图库分为 **35 张全屏图（250×122）** 和 **35 张日历专用图（174×122）**。日历版本基于同名全屏主题重新构图，画面和文字完整放入左侧区域，固定 `photo_x=0`，不再要求拖动裁切。右侧 76 列日期仍由设备生成。

23 张励志、武侠全屏图与对应日历版重新排版，第二行改为较大的粗黑字，减少细碎纹理和小字装饰。12 张无文字全屏图保持原像素。点击图库上方“全屏图 / 日历图”切换用途；下拉列表标注类型并隐藏不匹配项。

| 全屏图 250×122 | 日历图 174×122 |
|---|---|
| ![长风破浪全屏图](image/fullscreen/19-wind-and-waves.png) | ![长风破浪日历图](image/calendar/19-wind-and-waves.png) |

运行图片按用途保存在 `image/fullscreen/` 与 `image/calendar/`，每张有原生 PNG 和 8000 字节双平面像素文件。日历 PNG 宽174像素；其像素文件右侧留白至250像素，与现有固件协议兼容。旧路径的原图继续供历史模板、原图读回和备份使用，不会自动替换屏幕中的已存图库。

旧模板和自定义照片继续支持原有取景；新日历图不显示裁切控件。普通换图仍只发送一张，整组图库保存仍需明确确认，轮换设置不上传图片。浏览器图片容量增至200项，以容纳已有100项和新增70种选择，导入/读回边界同步更新。

70张图的PNG、打包像素与日历左区逐像素比对通过；87项JS回归及Edge 360/390/1280像素界面通过。生成使用内置imagegen，每个资产独立编辑，逐张核对原生尺寸中文字和完整构图。软件核对不替代实体屏光学和真手机蓝牙验收；本次未连接或写入设备。

## 1.1.10 历史说明


[打开网页](https://jasonydg.github.io/elink-web/?v=1.1.10) · 固件仍为 1.5.13，无需重新升级。

选图只预览。点击“显示当前图片”，确认替换当前画面后只发送一张；保留全部设备图库并停止自动换图。手机上不再因勾选图库编辑而把主按钮变成整组写入。

“自动换图设置”独立应用，直接复用设备卡槽，不上传图片。读取设备后恢复实际开关和间隔；从启用时开始计时，关闭网页仍可换图。全新工作区默认关闭。单张图库没有下一张，设置不会增加图片。

“管理整组离线图库”单独展开：加入、移除、替换先修改浏览器草稿。替换某位置先确认；保存时明确告知实际写图上限，并绑定设备图库版本，执行时发现变化会在写入前拒绝。现有固件采用双区整组提交，修改其中一张仍需重写整组；只改当前画面请使用单张显示。

设备卡槽清单和轮换设置来自蓝牙查询，预览与名称可以按设备 CRC32 复用浏览器图片。“读取原图”始终读取所选设备卡槽的 8000 字节并校验，不再被匹配缓存短路。未在本次打开后读取设备时明确显示“上次记录与草稿”；未知原图不再沿用另一组浏览器草稿。

本次直接从一块 1.5.13 实机读回全部 7 张原图（56,000 字节），逐张 CRC32 与 SHA256 一致。读取时该设备自动换图关闭。网页协议回归、360/390/1280 像素 Edge 界面及交付固件实际 Thumb 分钟轮换执行已验证。实机短时离线计时与恢复结果见本次项目报告；完整一小时/一天边界、光学与续航不由软件测试代替。

## 1.1.9 历史说明


[打开网页](https://jasonydg.github.io/elink-web/) · [Windows 管理端 1.5.14 与固件 1.5.12](https://github.com/JasonYDG/elink-web/releases/tag/manager-v1.5.14-r2) · [完整服务端源码](windows-manager/README.md)

本版修复保存图库后核对阶段停在90%的界面：服务与控制/电量通道发现均有15秒超时，恢复连接最多三次；显示核对清单与首张画面的实际读回字节进度。图片传输完成与设备保存成功分别表示，核对不符仍为待核对，不重发播放列表、不重复上传。原始提交回执丢失的设备或Windows原因尚未证实。

先点击“搜索附近屏幕”，在浏览器选择器中选中设备，将其加入屏幕列表；搜索不会切换当前连接。在对应屏幕卡片点击“连接”或“断开”。搜索新设备不再使用已勾选屏幕的身份，也不自动填入旧屏幕 MAC；指定卡片连接时仍核对设备身份，防止操作到其他屏幕。当前版本仍按串行方式连接和操作屏幕。

可选内置图库现有35张，原编号保持。晚安睡猫、山间列车、月球小兔、林间睡狐、原17号绝顶凌云、寒梅傲雪、青山绿水、书剑山河已下架；26号登高望岳更名为绝顶凌云。旧资源继续供已保存模板使用，用户模板和屏幕离线图库不删除；已有26号模板只更新未自定义的旧默认名称。所有图片像素及固件1.5.13字节保持不变。

本版另新增8张用户题字图，编号28–35：欲穷千里目、扶摇九万里、自强不息、上下求索、任平生、斩楼兰、射天狼、挑灯看剑。原图、预览与原生帧的来源和校验见ARTWORK.json。

本版另新增8张用户题字图，编号36–43：莫愁前路、春风得意、千淘万漉、青云之志、诗酒年华、鹏程万里、报国丹心、少年壮气。原图、预览与原生帧的来源和校验见ARTWORK.json。

页面移除升级包下载链接，保留“加载在线固件”。在线升级仍必须由浏览器获取固件；公开网站及GitHub中的固件资源仍可被提取，隐藏入口不提供固件保密保护。

保存到卡槽与自动换图分别设置。自动换图默认关闭，每次打开网页都需主动勾选；开启时默认每天一张，并提示刷新耗电。读取状态只取卡槽清单和当前画面，不下载全部卡槽原图。名称匹配浏览器已有记录和内置图库，旧固件没有保存未知自定义图片的原文件名。

卡槽支持“显示此图”和“读取原图”。手动显示先复用浏览器原图，缺少时只读所选卡槽；使用现有固件的单图显示指令，停止自动轮播并保留所有图库图片。仍需蓝牙连接和一次屏幕刷新，当前固件不支持一条指令直接选择任意 Flash 卡槽。

上传保留固件逐块 Flash 读回和整图 CRC 校验，七张图仍有 224 个有序写入步骤。写入阶段的状态查询从每块两次改为每四块一次、每图末尾一次，合计由 448 次降到 63 次；相同图库继续复用，不重复传图。显示提交使用 190 秒刷新等待，其余普通传输仍为 8 秒。新流程的实机耗时待测。

2.13 寸 DA14585 红白黑墨水屏，250 × 122 原生像素。网页使用访问者本机 Web Bluetooth，数据保存在当前浏览器 IndexedDB；GitHub 不运行家庭后台或提供蓝牙适配器。

本版配合固件 1.5.13，将首次图库的 120 KiB 空白检查拆为 120 次、每次 1 KiB 的只读请求，避免在单次蓝牙命令里同步扫描完整分区。全部检查通过后才创建元数据，未知内容不会被清除。Web 1.1.3 仅延长等待仍可能出现 GATT 失败及设备重启；具体复位原因尚未由实物日志确认。

首次保存请升级测试固件 1.5.13，再使用 Web 1.1.4。固件升级必须核对目标和版本、输入 `UPDATE` 再点“确认升级”；取消不创建任务，对象或升级包变化需重新确认。已有图库保留。历史 Windows 1.5.14 二进制没有新检查协议，首次保存请用新版网页。[固件增量源码、验证和兼容说明](firmware-updates/1.5.13/README.md)。

参考 4.2 寸方案的卡槽管理方法，增加“上次读回的播放槽”：显示设备已保存槽位、CRC32 和当前槽位，未提交进度另列。网页选图是待保存草稿；读取更新状态，应用才保存。仍为 7 张、双图像区和最后提交播放列表，容量与受保护的硬件布局保持。

网页在蓝牙空闲 5 分钟后断开连接，下次操作时自动重连已授权的屏幕。排队、写入、刷新和 OTA 期间保持连接。前台页面检测到意外掉线时会尝试重连，首次自动恢复失败后可点击屏幕卡片的“连接”，有排队任务时仍按 15 秒间隔恢复。手动断开、标签页交接和切换到 API 推送时按操作要求释放连接。重连不重放已提交操作。

## 功能

- 最新固件及显示能力识别，电压、当前页面、图库配置、8000 字节 RAM 像素读回；读回不是光学拍照。
- 新版时钟、刷新策略、时区、设备月历、左图右日期的图片日历、农历、当天节气或下一节气倒计时。
- 35 张中文命名的原生三色图，上传、裁切、旋转、缩放；图片日历可左右取景。
- 图片与图片日历共用离线轮播的选图、顺序、位置、间隔。1.5.11 最多 7 张，每天一张可七天一轮；旧固件仍按 4 张上限。关闭网页后设备继续换图。
- 读取设备时恢复播放列表。新固件可只读取回未知原图，逐张校验 CRC32；修改其中一张，其余设置保留，点击应用才保存。旧固件没有原图接口时会提示升级。
- 离线提醒、星期重复、持续时间、今日任务汇总、安装读回、完成与取消。
- 串行任务、置顶进度、等待取消、历史与未知结果保护；提交中断不自动重复提交。
- 网页 OTA：直接加载在线测试固件 1.5.13，也可选择本地升级包；专用应用包校验、非活动区上传、逐字节读回、单次提交及重启版本核对。

安卓使用 Chrome；Windows 使用支持 Web Bluetooth 的 Chrome/Edge，通过 HTTPS 打开本页。选择 ELINK 开头的屏幕，并关闭其他连接端。浏览器不会提供真实硬件 MAC，web-... 是本站设备标识，可通过设备名称及手动 MAC 核对。1.5.2 的原有读取/控制保留，新增功能按能力开放。

支持长写入的连接使用 128 字节像素载荷（63 包），容量不足或旧固件回退 17 字节（471 包）。屏幕清屏和三色刷新仍需等待。OTA 先用无存储写入的请求检查 136 字节连接容量，未通过则在擦写前拒绝；只能选择 .elink-update.json，不能使用全片 SPI 镜像。

升级步骤：连接屏幕并读取状态，只选择一台；在“蓝牙固件升级”点击“加载在线固件 1.5.13”，验证通过后点击“开始蓝牙 OTA”。核对设备及版本，输入 `UPDATE` 并点击“确认升级”后才会提交任务。保持供电、网页前台及蓝牙连接，等待重启版本核对完成，再保存图片。仅适用于 DA14585 五触点 250×122 黑白红屏；首次从原厂固件启用优化固件仍需原有有线安装流程。1.5.13 为候选测试固件，实物蓝牙、显示、掉电及长期稳定性待验收。旧 1.5.12 包仍保留原路径和字节。

## 数据

现有数据库名、schema、记录 ID 和历史保留，无需清空网站数据。清除数据前导出 JSON；导入前自动备份原工作区，并停止旧队列和电脑更新计划。授权不跨域，迁移后核对设备名称重新关联。电脑计划依赖页面运行，已保存的离线图库和提醒由设备执行。

旧 Windows SQLite 备份可在电脑只读转换后导入：

```powershell
python tools/convert-backup.py old-backup.sqlite3 elink-backup.json
```

## 源码、许可与检查

main 保存网页及 windows-manager/ 源码；gh-pages 只发布静态运行资源，支持 /elink-web/ 子路径。Windows 程序入口与数据路径见服务端说明。不发布本机数据库、设备 Flash 备份、凭据或私钥。

```powershell
node --test tests/*.test.js
```

图像原生帧及哈希保持不变，来源见 ARTWORK.json。动态文字使用 Fusion Pixel 和 Unifont 原始点阵，许可见 fonts/FusionPixel-OFL.txt、fonts/Unifont-LICENSE.txt。图片日历使用与固件同源的字形表 fonts/calendar-glyphs.json；未复制 4.2 寸固件的专有字体。

所有上屏文字使用固定点阵，浏览器不再重新栅格化文字。协议模拟、浏览器界面及像素对照检查不能代替真实手机蓝牙、实体显示、续航和掉电验收；本次为候选测试发布。


Web 1.1.5：实机发现播放列表已提交后 Windows 仍可能中止 BD03 回执。网页此时最多重连 3 次，只读核对固件、播放序号、完整配置和首张像素；不重发 BD03、不重新上传。未提交成功、目标改变、持续断线或读回不符仍保留待核对结果。


单台实机验证：本地 6B8D58 已通过 1.5.13 OTA、首次 7 张图库保存及新工作区 56,000 字节 Flash 读回；[验证范围](firmware-updates/1.5.13/PHYSICAL_VALIDATION.json)。实测为 Windows Bleak/WinRT，Edge 原生蓝牙、光学及真实掉电尚待验收。


完整图片模式实测：6B8D58 显示“长风破浪”，250×122 全部 8000 字节重连读回一致；用户确认“画面正常”。原有 7 张离线图库保留，轮播暂停。仅此一块屏幕验证，传输使用 Windows Bleak/WinRT。
