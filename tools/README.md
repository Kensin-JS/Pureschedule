# 验收与发布

- 使用 Node.js 24，在根目录运行 `npm ci --ignore-scripts` 后执行 `npm test`。不要在云函数源目录安装依赖，离线用例通过 mockenv 加载网络和 SDK 桩。
- `node tools/patrol.js` 额外连接本机 9421 端口。没有模拟器时会明确标记跳过。
- `node tools/sync-build.js --check` 核对云端构建副本。修改前端 build.js 后用同一命令去掉 --check 更新。
- 在忽略文件 .privacy-patterns 或环境变量 KB_PRIVACY_PATTERNS 中补充项目私有正则，每行一条或填写 JSON 数组。检查结果只记录文件和行号。
- 新增页面需注册路由、检查绑定和分享入口。完整测试范围不含真实账号、短信、真机授权、广告回调和云端连通性。
