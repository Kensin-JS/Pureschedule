# 无印简化课表 (Pureschedule)

面向广东海洋大学学生的个人课表、成绩、公选课、考试与空教室查询微信小程序。

> **⚠️ 许可重要提醒（源码公开，部署需授权）**
> 本项目采用 **Source-Available 许可协议（见 [`LICENSE`](./LICENSE)）**：
> - **允许**：公开查看源码、学习交流、代码安全与隐私审计、提交 Issue / PR。
> - **禁止**：**未经版权人书面许可，禁止任何形式的二次部署、上线发布（含重新部署小程序/云函数/代理服务）、二次分发或商业用途。**
> - 如需申请部署授权，请联系邮箱 `invaidjiang@gmail.com`。

---

## 核心功能（v1.0.3 – v1.0.8）

- **全站转发与朋友圈分享（v1.0.8）**：全站 10 个页面统一接入右上角转发给朋友与分享到朋友圈（`utils/share.js`），统一落地首页 `/pages/index/index`，并使用无隐私空课表封面图（`share-card.png`）与 1:1 居中徽标图（`share-timeline.png`）；设置页与关于页新增「分享给好友」快捷按钮，云函数同步补充脱敏网关 5xx 诊断日志（`formatGatewayDiag`）。
- **全局主题配色与自定义背景（v1.0.7）**：`pages/appearance/` 与 `utils/theme.js` 提供 6 套全局 Material Design 3 配色方案（海大蔚蓝、薄荷森绿、鸢尾淡紫、琥珀暖橘、绯樱莓粉、极简石墨），支持推荐色点与 HSL/HEX 精确自定义调色（联动全局组件与课程卡），并支持相册选图持久化与 4 套渐变背景壁纸（可调不透明度、柔雾遮罩浓度、模糊度与作用范围开关）。
- **Material Design 3 课表网格**：精简为 1–10 节周课表视图，支持当前月份角标、今日高亮、非本周课程灰显、实践/无固定时段课程尾注与详情弹层；支持**历年学年/学期切换**与**左右滑动切周**。
- **空教室实时查询（N2155）**：`pages/classroom/` 支持按周次、星期、节次、校区、楼栋与类别多条件实时检索，自动带入当前周次与时段并支持分页加载、关键词/座位数筛选及跨校区楼栋隔离。
- **快速按需同步与 6 小时票据静默刷新**：
  - 默认首次/日常同步采用本学期快速模式（`scope: 'current'`），优先抓取本学期课表与考试并保持总学分/GPA 与通识公选课（`gxk`）完整，大幅缩短等待耗时。
  - 引入 6 小时加密会话票据（`sessionTicket` / `syncWithTicket`），有效期内查空教室或刷新数据无需重复输入密码与二次认证。
  - 成绩详情支持按学期按需补全分项明细（`gradeDetail`），设置页与功能页横幅提供一键「同步全部历史数据」入口。
- **成绩、通识公选与考试日程**：按学年学期筛选成绩、加权 GPA 统计、平时分/期末分/占比分项构成、通识选修学分汇总与考试时间/考场/座位号展示。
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
├── miniprogram/                 # 微信小程序前端（严格 ES5 规范）
│   ├── pages/                   # index / grades / gxk / exams / classroom / appearance / login / cookieimport / settings / about
│   ├── utils/                   # build.js / sync.js / theme.js / share.js / cas.js / aes.js / cookie.js / jwdata.js / request.js / changelog.js
│   ├── data/snapshot.js         # 空占位快照（不含任何个人数据）
│   └── images/                  # 应用 Logo 与功能图标
├── cloudfunctions/getSchedule/  # 微信云函数（CAS + MFA 登录、Cookie 同步、票据刷新、成绩明细与空教室查询）
├── server/                      # 构建一致性校验与纯函数单测脚本
├── tests/mock-e2e/              # 全离线 Mock 端到端测试套件（不发起真实网络请求）
├── tools/                       # 一键巡检脚本 (patrol.js) 与模拟器冒烟脚本
├── project.config.json          # 小程序工程配置（AppID 已脱敏占位）
├── LICENSE                      # 源码公开与部署限制许可协议
└── NOTICE                       # 上游项目与构建模型致谢
```

## 本地离线测试（无需账号、不联网）

在仓库根目录执行（需 Node.js 16+）：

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

## 意见反馈与许可联系

- 邮箱：`invaidjiang@gmail.com`
