# 参与 Verso 开发

遇到阅读上的麻烦，可以先看[已有讨论](https://github.com/Em-perseon/zotero-verso/issues)，也可以直接[提 Issue](https://github.com/Em-perseon/zotero-verso/issues/new)。说清楚你读到哪一步、想做什么、实际发生了什么就很有帮助。分享截图或日志前，请遮住账号、本机路径、私人对话和未公开的论文。

## 从哪里开始改

| 想改的地方 | 对应源码 |
| --- | --- |
| 侧栏、输入和历史列表 | [sidebar.js](../content/sidebar.js) · [style.css](../content/style.css) |
| 选段讨论、页边气泡和原文位置 | [discussions.js](../content/discussions.js) · [anchors.js](../content/anchors.js) |
| 文献与对话的关联、PDF 上下文 | [paper-index.js](../content/paper-index.js) · [protocol.ts](../src/protocol.ts) |
| 跨文献引用和检索 | [reading.js](../content/reading.js) · [lookup.js](../content/lookup.js) |
| 框选提问、保存笔记和导出 | [regions.js](../content/regions.js) · [answer-tools.js](../content/answer-tools.js) |
| 本机 Codex 和 ChatGPT 网页入口 | [codex-client.ts](../src/codex-client.ts) · [native-chat.js](../content/native-chat.js) |
| 回答排版、公式和交互图表 | [markdown.js](../content/markdown.js) · [visualize.js](../content/visualize.js) |
| 插件入口、启动和设置 | [bootstrap.js](../bootstrap.js) · [main.ts](../src/main.ts) · [preferences.js](../content/preferences.js) |
| 界面文案和插件描述 | [界面翻译](../locale/) · [插件名称和描述](../_locales/) |
| 离线演示、自动测试和 Zotero 实测 | [dev](../dev/) · [tests](../tests/) · [scripts/native](../scripts/native/) |

[src](../src/) 里的 TypeScript 编译到 [content](../content/)。如果两处有同名的 `.ts` 和 `.js`，请改 `.ts`，下次编译会覆盖生成的 `.js`。新增 TypeScript 模块时，请把对应的生成文件加入 [.gitignore](../.gitignore)。

## 验证改动

使用 Node.js 22 或更新版本，在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run check
npm test
```

修改侧栏时，可以用 `npm run preview` 预览模拟对话。涉及 PDF 选区、页边定位或跨文献切换时，请参考[构建和验证](../DEVELOPMENT.md)，在独立的 Zotero 测试库里检查。构建产物放在 `dist/`，本机测试记录放在 `output/`，这两个目录都不会提交。

## 从提交到发布

从最新的 `main` 新建分支，提交 PR 时写明解决了什么问题和验证方法。界面改动可以附一张使用示例数据的截图。

[GitHub Actions](../.github/workflows/ci.yml) 会在代码分支推送和向 `main` 提交 PR 时，用 Node.js 22 和 24 做静态检查、运行测试、构建插件与离线演示。测试安装包及校验值保留 7 天。改到笔记、跨文献引用或升级流程时，请用[独立测试库](reading-lab.md#构建与验证)核对旧数据和手动编辑。

检查通过并处理完评审意见后再合并。合并不会发布插件。等试用反馈确认后，再为正式版核对版本号、安装包校验值、更新说明和下载链接。发布安装包后再更新 `updates.json`。

[使用指南](README.md) · [返回项目首页](../README.md)
