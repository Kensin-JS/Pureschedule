# 无印简化课表 (Pureschedule)

面向广东海洋大学学生的个人课表、成绩、公选课与考试查询微信小程序。

> **⚠️ 许可重要提醒（源码公开，部署需授权）**
> 本项目采用 **Source-Available 许可协议（见 [`LICENSE`](./LICENSE)）**：
> - **允许**：公开查看源码、学习交流、代码安全与隐私审计、提交 Issue / PR。
> - **禁止**：**未经版权人书面许可，禁止任何形式的二次部署、上线发布（含重新部署小程序/云函数/代理服务）、二次分发或商业用途。**
> - 如需申请部署授权，请联系邮箱 `invaidjiang@gmail.com` 或微信 `TalosJiangYi`。

---

## 核心功能

- **周课表视图与交互**：按周次展示课程网格、今日高亮、节次时间、非本周课程灰显、实践/无固定时段课程尾注与课程详情弹层；支持**历年学年/学期课表切换**与**左右滑动切周**。
- **成绩与分项明细**：按学年学期筛选、加权 GPA 统计，点击课程可查看**平时分 / 期末分 / 占比**分项构成与完整课程信息。
- **通识公选课与考试安排**：独立展示通识选修课学分汇总与考试时间、考场、座位号。
- **多方式同步与高可用容错**：支持**账号密码登录**（兼容教务二次认证 MFA）、**短信验证码登录**（含图形验证码）与**电脑浏览器 Cookie 导入同步**；内置教务强制确认拦截智能提示与统一认证网关 502 自动重试。
- **设置与关于页**：同步状态查看、一键清除本地缓存与隐私说明。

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
- **字段白名单**：构建模块（`build.js`）严格按白名单提取课表/成绩/考试字段，主动丢弃手机号、证件号、学号、姓名等敏感字段。
- **零内置个人数据**：仓库中的 `miniprogram/data/snapshot.js` 仅为空占位结构（四分区均为 `null`）。

## 目录结构

```text
├── miniprogram/                 # 微信小程序前端（严格 ES5 规范）
│   ├── pages/                   # index / grades / gxk / exams / login / cookieimport / jwweb / settings / about
│   ├── utils/                   # build.js / sync.js / cas.js / aes.js / cookie.js / jwdata.js / request.js
│   ├── data/snapshot.js         # 空占位快照（不含任何个人数据）
│   └── images/                  # 应用 Logo 与赞赏码
├── cloudfunctions/getSchedule/  # 微信云函数（CAS + MFA 登录、Cookie 同步、成绩明细抓取）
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
# 运行全部 Mock 端到端测试（含云函数、Cookie 罐 Path 隔离、MFA、成绩分项明细等）
node tests/mock-e2e/run_all.js

# 校验前端与云函数构建脚本一致性
node server/check_build_parity.js
```

## 参考与致谢

- 本项目参考了开源项目 [gdou-shiguang-tools](https://github.com/mingweichen069-eng/gdou-shiguang-tools)（详见 [`NOTICE`](./NOTICE)）。
- 依托 DeepSeek v4.1 Flash、Gemini 4 Neon、Hydrogen、GLM 5.4、MiniMax M3.1 Flash 进行构建。

## 意见反馈与许可联系

- 邮箱：`invaidjiang@gmail.com`
- 微信：`TalosJiangYi`
