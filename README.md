[![Verso for Zotero · 点击观看 50 秒演示](docs/images/verso.webp)](https://em-perseon.github.io/zotero-verso/#play)

<p align="center">
  <a href="https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/verso-0.2.4.xpi">下载插件 v0.2.4</a> · <a href="https://em-perseon.github.io/zotero-verso/#play">观看 50 秒演示</a> · <a href="https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html">离线体验</a> · <a href="docs/README.md">使用指南</a> · <a href="#反馈与贡献">反馈与贡献</a> · <a href="README.en.md">English</a>
</p>

**在 Zotero 里，回到你提问的那句话。**

用 Codex 问整篇论文，或选中几行，点「提问」单独讨论。切换论文，右栏里的对话也跟着切换。下次读到同一段，点页边气泡就能接着聊。

> 当前分支是 [阅读实验版 0.3.0-beta.2](docs/reading-lab.md)。支持引用其他论文、跨文献检索、框选提问和保存笔记。上方下载链接仍指向稳定版。[查看实验版的构建和试用步骤](docs/reading-lab.md#构建与验证)。

## 开始使用

这是首个公开预览版，已在 macOS 的 Zotero 10 上测试。Windows 和 Linux 尚未实测。选段讨论需要本机安装 Codex CLI。发送问题时，论文内容可能会交给所选模型处理。使用未公开的研究材料前，请先阅读[数据与权限](#数据与权限)。

1. 安装 [Zotero 10](https://www.zotero.org/download/) 和 [Codex CLI](https://developers.openai.com/codex/cli/)。
2. 在 [GitHub Releases](https://github.com/Em-perseon/zotero-verso/releases/tag/v0.2.4) 下载 `verso-0.2.4.xpi`。打开 Zotero 的「工具 → 插件」，点齿轮，选择「从文件安装插件」，选中下载的 XPI。
3. 如果本机 Codex 已登录，可以直接使用。否则在「设置 → Verso」里点「使用 ChatGPT 登录」。若找不到程序，在设置中填写 Codex 可执行文件的绝对路径，再保存并重新连接。
4. 打开 PDF，展开右栏，点书本图标进入 Verso。输入问题后按 Enter 发送，Shift + Enter 换行。点信息、摘要或笔记图标即可切回文献详情。

想先试试手感，可以下载[离线演示](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html)，用浏览器打开，把除数从 1 拖到 8，看看三个词的注意力权重怎么变。演示使用模拟回答，无需登录。页边气泡和选段讨论需要在 Zotero 里体验。

视频取自 Zotero 测试库，问答为示例。

## 在原文旁提问

- **单独讨论**　划选原文，点「提问」。在右栏输入问题，也可以点浮窗图标，把讨论移到原文旁。
- **一起比较**　每选中一段就点「加入主对话」，把几处原文放在一起提问。
- **回到当时的讨论**　鼠标移到页边气泡上，原文就会高亮。点气泡继续问，或点对话里的页码回到原文。标记不会改动 PDF。
- **切换论文**　点右栏顶部的对话标题，在「本文」里找这篇论文的讨论，或在「全部文献」中搜索其他论文的对话。

## 在本机对话里看图

![在 Zotero 中阅读 Transformer 笔记，拖动 Verso 右栏里的滑块观察注意力权重](docs/images/reader.png)

*上图取自 macOS 上的 Zotero 10 测试库，使用基于 [Attention Is All You Need](https://arxiv.org/abs/1706.03762) 的阅读笔记、模拟对话和教学示例图。实际回答是否配图由模型决定。*

如果本机 Codex 安装了官方 Visualize 技能，可以试着问「用一张能拖动参数的图，解释注意力分数为什么要除以 √dₖ」。Verso 直接展示 Codex 的回答，不会额外请求模型绘图。[查看支持的图表和回放条件](docs/README.md#查看图表)

## 使用 ChatGPT 网页和桌面端

点右上角的地球图标可以打开 ChatGPT 网页版，或给当前论文关联一个已有对话。网页模式下，划选后可点「复制选段和页码」再粘贴到网页。插件不会自动上传 PDF 或导入网页聊天记录。[了解网页和桌面端的用法](docs/README.md#使用-chatgpt-网页和桌面端)

## 数据与权限

划选原文或打开浮窗不会发送问题。点击发送后，Codex 会收到问题、选段、论文信息和相关 PDF 内容，并可能将它们交给所选模型。默认只可写入当前会话的图表目录。请先确认材料是否适合分享。

文献关联、选段和位置保存在本机 Zotero 中，对话正文由 Codex 保存。共享存储时，归档或删除对话也会影响 Codex 中的同一会话。[查看存储位置与权限](docs/README.md#数据与权限)

## 反馈与贡献

**你上一次读论文时，在哪一步不得不切到另一个窗口？** 欢迎[开一个 Issue](https://github.com/Em-perseon/zotero-verso/issues/new)，讲讲当时想弄懂什么、怎么做的、哪一步最费事。还没想好怎么改也可以。

- 遇到问题时，请附上系统、Zotero、Verso 和 Codex 的版本，以及最短复现步骤。分享截图和日志前请遮住本机路径、账号信息、私人对话和未发表的论文内容。
- 想一起改进？可以先看[已有讨论](https://github.com/Em-perseon/zotero-verso/issues)和[贡献指南](docs/CONTRIBUTING.md)。欢迎提交 PR，修正文档、补测试或改进阅读体验。

## 致谢

Verso 基于 [Zotero Codex](https://github.com/RTLiang/zotero-codex) 二次开发，沿用了原项目中连接 Codex、提取 PDF 内容、将主对话与文献关联的代码。感谢 Zotero Codex 的作者和贡献者。

在此基础上，我们重新设计了阅读侧栏，加入了独立的选段讨论和页边气泡。把鼠标移到气泡上，就能看清当时选中的原文，点一下就能接着聊。

[开发与验证](DEVELOPMENT.md) · [MIT 许可](LICENSE) · [上游版本和第三方声明](NOTICE.md)
