# 无印简化课表 (Pureschedule)

面向广东海洋大学学生的个人课表、成绩、公选课、考试与空教室查询微信小程序。

> **⚠️ 许可重要提醒（源码公开，部署需授权）**
> 本项目采用 **Source-Available 许可协议（见 [`LICENSE`](./LICENSE)）**：
> - **允许**：公开查看源码、学习交流、代码安全与隐私审计、提交 Issue / PR。
> - **禁止**：**未经版权人书面许可，禁止任何形式的二次部署、上线发布（含重新部署小程序/云函数/代理服务）、二次分发或商业用途。**
> - 如需申请部署授权，请联系邮箱 `invaidjiang@gmail.com`。

---

## v1.4.0 更新

- 课表壁纸可调节上下左右留白和课程字号，点击预览可放大。今日日程没有安排时显示每日鼓励语，可在设置中关闭。
- 切换日期和展开详情增加过渡动画，可在「设置 → 课表与页面动画」关闭。
- 换号前二次确认，取消后保留旧资料。确认后清除原账号在本机的课程、日程、便签、好友和目标等资料。旧请求不能再覆盖新账号数据。
- 修正单双周、学期开始前的日程与单次调课。减少成绩搜索、课表切换和壁纸导出时的重复工作。
- 保留三个主标签页，其他页面按需加载，原分享路径不变。
- 云函数要求微信可信调用身份和独立的服务端环境变量 `KB_MFA_KEY`，请使用密码学安全随机源生成至少 32 字节的密钥。旧版会话失效后需重新登录。不要将密钥写入仓库或客户端。
- 公开源码中的 `project.config.json` 和 `miniprogram/config.local.js` 仅含占位配置。授权部署者应单独配置，遵守本仓库许可。

## v1.3.0 更新

- 湖光校区广学楼、明德楼的指定连堂课显示提前上课时间。
- **单次调课与停课**　点选周课表中当周的课程，可调整某一次课的周次、星期、节次或地点，也可停课。进入「学期统计」即可撤销。
- **冲突检测与学期统计**　加课和调课时会提示重叠周次和节次，可选择保留。学期统计按周汇总课量，每天按 10 节计算空闲，重叠时段只扣除一次。
- **目标 GPA 反算**　在「成绩 → GPA 模拟 → 目标反算」中输入目标总 GPA 和剩余学分，查看所需的加权平均绩点。
- **课表一致性**　今日、壁纸和好友转递采用调整后的课表，转递不包含便签。改进跨天刷新、周次解析、考试状态和同步失败时的缓存保留。

切周复用课表和便签，今日页按分钟局部刷新。学期按北京时间估算，2–7 月为春季，其余月份为秋季，开学日和周数优先采用教务校历。特殊短学期请核对教务安排。

## 核心功能（v1.0.3 – v1.2.0）

- **全局深色模式与 10 套 MD3 配色方案（v1.2.0）**：`pages/appearance/` 与 `utils/theme.js` 支持「浅色 / 深色 / 跟随系统」三档切换，联动原生导航栏、底部 `tabBar` 与全部 13 个页面；内置 10 套 Material Design 3 配色（海大蔚蓝、薄荷森绿、鸢尾淡紫、琥珀暖橘、绯樱莓粉、极简石墨、碧海青岚、绯霞丹红、暮色靛青、抹茶青柠）与 HSL/HEX 自定义调色；4 套渐变背景配套夜间深色版，相册自选背景图在深色模式下自动压暗并叠加暗遮罩保护。
- **「今日」时间轴升级：进行中进度、每周重复与倒计时（v1.2.0）**：`pages/today/` 与 `utils/schedule_util.js` 支持课程/考试/临时安排进行中实时高亮、进度条与剩余时长提示；临时安排新增「每周重复」（可设星期与起止周次、按日独立打卡）；顶部新增重要日程倒计时条（含四六级、期末周、考研、放假预设）。
- **课程便签、手动加课与教务调课/隐藏（v1.2.0）**：`pages/index/` 与 `utils/local_store.js` 支持按课程名保存作业/备注便签（重同步不丢失），支持顶栏「+ 加课」手动添加自定义课程，以及对教务课程临时调整时间/地点、隐藏或一键恢复。
- **成绩全学年、搜索筛选、趋势图与 GPA 模拟（v1.2.0）**：`pages/grades/` 默认一次性列出全部学年成绩（支持下拉筛选），新增跨全学期关键词搜索、必修/选修/不及格筛选与排序、Canvas 2D 学期 GPA 折线趋势图以及 GPA 模拟试算器。
- **公选目标学分进度与培养方案抓取（v1.2.0）**：`pages/gxk/` 新增公选课目标学分与毕业总学分进度条（支持教务 `N255076` / `N105515` 在线抓取与本地自填双层兜底）。
- **原生三页签导航与「今日」时间轴日程（v1.1.0）**：`app.json` 升级原生底部 `tabBar`（「今日」｜「周课表」｜「设置」，选中色随全局主题联动）；`pages/today/` 自动聚合当日课程、考试与个人临时安排，支持日期切换、实时此刻线、本周无固定时段实践课提示及未登录离线使用；`local_store.js` 将个人临时日程与好友课表独立隔离存储。
- **双人课表比对 & 纯离线转递码（v1.1.0）**：`pages/compare/` 支持输入展示昵称后将当前学期编码为纯离线 `PSKB1:...` 转递码（字典去重 + 周次位掩码 + 纯 JS LZ77 + CRC-16 + Base64Url，`pages/compare/transfer.js`）并生成本地 Canvas 二维码（`pages/compare/qrcode.js`）；支持剪贴板识别与 `wx.scanCode` 扫码导入 1 位好友，在「周课表」与「今日」页一键切换双色对比「我 vs Ta」并计算共同空闲时段（`utils/schedule_util.js`）。
- **课表壁纸导出、切周动画与广告位封装（v1.0.9）**：新增 `pages/wallpaper/` 支持整周课表壁纸实时预览（版面内容、主题/纯白/深色底色、卡片不透明度、锁屏时间留白）与 Canvas 2D 高清保存相册；首页新增「关闭 / 轻柔 / 灵动」三档切周动画与边界回弹；`utils/ad.js` 封装设置页 Banner 与激励视频控制器（含 24h 补偿凭证与无填充临时放行；开源仓库广告位 ID 已脱敏置空）。
- **全站转发与朋友圈分享（v1.0.8）**：全站页面统一接入右上角转发给朋友与分享到朋友圈（`utils/share.js`），统一落地首页 `/pages/index/index`，并使用无隐私空课表封面图（`share-card.png`）与 1:1 居中徽标图（`share-timeline.png`）；设置页与关于页新增「分享给好友」快捷按钮，云函数同步补充脱敏网关 5xx 诊断日志（`formatGatewayDiag`）。
- **多方式同步与高可用容错**：支持**账号密码登录**（兼容教务二次认证 MFA）、**短信验证码登录**（含图形验证码）与**电脑浏览器 Cookie 导入同步**；内置教务强制确认拦截智能提示与统一认证网关 502 自动重试。
- **设置与关于页**：`pages/settings/` 与 `pages/about/` 提供同步状态管理、历史全量同步、更新日志（`changelog.js`）、一键清除本地缓存，以及微信官方喜欢开发者 `<reward>` 组件与原生 `<button open-type="feedback">` 意见反馈入口。

## 架构与隐私承诺

```text
微信小程序前端 (miniprogram/)
   │  仅本地存储 wx.getStorageSync('localData')
   ▼
腾讯云云函数 (cloudfunctions/getSchedule/)
   │  实时代理登录并解析教务数据（内存中完成）
   ▼
学校教务系统
```

- **服务端零存储**：由于小程序平台限制，登录与数据抓取通过腾讯云云函数完成；云函数**不建数据库、不落盘、不记录账号密码或 Cookie 原文**，所有个人数据仅缓存在用户本机微信存储中。
- **字段白名单**：构建模块（`build.js`）严格按白名单提取课表/成绩/考试/空教室字段，主动丢弃或脱敏手机号、证件号、学号、姓名等敏感字段。
- **零内置个人数据**：仓库中的 `miniprogram/data/snapshot.js` 仅为空占位结构（四分区均为 `null`）。

## 目录结构

```text
├── miniprogram/                 # 微信小程序前端（新增模块采用 ES5）
│   ├── pages/                   # today / index / compare / wallpaper / grades / gxk / exams / classroom / appearance / login / cookieimport / settings / about
│   ├── utils/                   # build.js / sync.js / theme.js / share.js / ad.js / schedule_util.js / local_store.js / cas.js / cookie.js / changelog.js
│   ├── theme.json               # 微信原生浅/深色窗口配置
│   ├── data/snapshot.js         # 空占位快照（不含任何个人数据）
│   └── images/                  # 应用 Logo、TabBar 图标与分享封面图
├── cloudfunctions/getSchedule/  # 微信云函数（CAS + MFA 登录、Cookie 同步、票据刷新、成绩明细与空教室查询）
├── server/                      # 构建一致性校验与纯函数单测脚本
├── tests/mock-e2e/              # 全离线 Mock 端到端测试套件（不发起真实网络请求）
├── tools/                       # 一键巡检脚本 (patrol.js) 与模拟器冒烟脚本
├── project.config.json          # 小程序工程配置（AppID 已脱敏占位）
├── LICENSE                      # 源码公开与部署限制许可协议
└── NOTICE                       # 上游项目与构建模型致谢
```

## 本地离线测试（无需账号、不联网）

修改 `miniprogram/utils/build.js` 后运行 `node tools/sync-build.js` 生成云函数副本，用 `node tools/sync-build.js --check` 检查一致性。离线套件的模拟时钟与 2026 年秋季样本对齐，另有跨学期用例。

在仓库根目录执行（本地工具使用 Node.js 22.14+，建议 24。执行 npm ci 可启用 Acorn 语法检查）：

```bash
# 运行一键离线巡检（含 Mock 端到端、构建一致性、隐私护栏等）
node tools/patrol.js --skip-sim

# 单独运行全部 Mock 端到端测试
node tests/mock-e2e/run_all.js

# 校验前端与云函数构建脚本一致性
node server/check_build_parity.js
```

## 参考与致谢

- 本项目参考了开源项目 [gdou-shiguang-tools](https://github.com/mingweichen069-eng/gdou-shiguang-tools)（详见 [`NOTICE`](./NOTICE)）。
- 依托 DeepSeek v4.1 Flash、Gemini 4 Neon、Hydrogen、GLM 5.4、MiniMax M3.1 Flash 进行构建。

## 扫码体验

在微信中搜索 **「无印简化课表」** 即可体验全部功能（课表、今日时间轴、双人课表比对、空教室、成绩与公选学分进度）。

<!-- 如需在 GitHub 直接展示小程序码，请在微信公众平台导出小程序码并保存至 docs/images/miniprogram-qrcode.png 后取消下方注释：
<p align="center">
  <img src="docs/images/miniprogram-qrcode.png" alt="无印简化课表微信小程序码" width="220" />
</p>
-->

## 意见反馈与许可联系

- 邮箱：`invaidjiang@gmail.com`
