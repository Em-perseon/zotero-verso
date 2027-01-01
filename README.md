# Verso for Zotero

[English](README.en.md) · [下载插件 v0.2.4](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/verso-0.2.4.xpi) · [50 秒视频](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4) · [离线演示](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html) · [反馈与贡献](#反馈与贡献)

**在 Zotero 里，回到你提问的那句话。**

读论文时，可以在右栏问 Codex 整篇论文讲了什么，也可以选中几行，点「提问」单独讨论。下次再读到这段，点页边气泡就能看到当时的原文和回答。换一篇论文，「本文」里的对话也跟着切换。

[![Verso 操作演示。全文提问、点击页码、划词追问、切换论文、从页边找回对话](docs/walkthrough.webp)](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4)

[下载完整视频 · 50 秒 · 1080p · 含配乐](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4) ｜ [试用 Transformer 离线演示](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html)

*视频取自 macOS 上的 Zotero 测试库，问答为示例。演示使用本机 Codex。已有的 ChatGPT 网页对话可以手动关联链接，历史记录不会自动导入。*

## 开始使用

这是首个公开预览版，已在 macOS 的 Zotero 10 上测试。Windows 和 Linux 尚未实测。选段讨论需要本机安装 Codex CLI。发送问题时，论文内容可能会交给所选模型处理。使用未公开的研究材料前，请先阅读[数据与权限](#数据与权限)。

1. 安装 [Zotero 10](https://www.zotero.org/download/) 和 [Codex CLI](https://developers.openai.com/codex/cli/)。
2. 在 [GitHub Releases](https://github.com/Em-perseon/zotero-verso/releases/tag/v0.2.4) 下载 `verso-0.2.4.xpi`。打开 Zotero 的「工具 → 插件」，点齿轮，选择「从文件安装插件」，选中下载的 XPI。
3. 如果本机 Codex 已登录，可以直接使用。否则在「设置 → Verso」里点「使用 ChatGPT 登录」。若找不到程序，在设置中填写 Codex 可执行文件的绝对路径，再保存并重新连接。
4. 打开 PDF，展开右栏，点书本图标进入 Verso。输入问题后按 Enter 发送，Shift + Enter 换行。点信息、摘要或笔记图标即可切回文献详情。

想先试试手感，可以下载[离线演示](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html)，用浏览器打开，把除数从 1 拖到 8，看看三个词的注意力权重怎么变。演示使用模拟回答，无需登录。页边气泡和选段讨论需要在 Zotero 里体验。

## 在原文旁提问

在 Zotero 主窗口的 PDF 阅读标签页中，划选一句话后可选两种操作。

- 点「提问」在右栏打开选段讨论。页码和引文都可以点，点一下就能回到原文。顶部的返回箭头可以切回主对话。
- 点「加入主对话」只把这段引文放进主对话草稿，适合把几处原文放在一起比较。

需要边读边问时，点右上角的浮窗图标，把选段讨论移到原文旁。可拖动标题栏移动小窗，点分栏图标移回右栏。按 Esc 收起。主对话的输入、滚动位置和已打开的图表保留在原处。

发送后，原文下方会留下细线。鼠标移到页边气泡或用键盘聚焦气泡，就能看清当时选中的每一行。点击气泡可以接着问，或跳到主对话里的对应问题。虚线气泡代表还没发出的选段草稿。标记只在 Verso 里显示，不会改动 PDF 或添加 Zotero 批注。

在「本文」历史中可以查看选段页码，按原文搜索选段讨论。未发送的选段草稿只在当前阅读标签页保留。分屏时气泡按主视图定位。ChatGPT 网页模式仍使用「复制选段和页码」。

点击侧栏顶部的对话标题，展开历史记录。「本文」只列出当前文献的主对话和选段讨论。「全部文献」可以搜索所有已关联 Zotero 文献的 Verso 对话。点击其他文献的对话会切换到对应文献。Verso 会记住这篇文献最近一次打开的会话。重开论文时，插件从当前 Codex 存储目录读取对话和原图。点击「放大」可查看细节。

## 在本机对话里看图

![在 Zotero 中阅读 Transformer 笔记，拖动 Verso 右栏里的滑块观察注意力权重](docs/reader.png)

*上图取自 macOS 上的 Zotero 10 测试库，使用基于 [Attention Is All You Need](https://arxiv.org/abs/1706.03762) 的阅读笔记、模拟对话和教学示例图。实际回答是否配图由模型决定。*

直接在右栏提问即可。安装了官方 Visualize 技能的 Codex 可以自行决定是否配图。想指定交互效果，可以问「用一张能拖动参数的图，解释注意力分数为什么要除以 √dₖ」。Verso 不追加绘图指令，也不发起第二次模型请求。

默认文件权限为「仅写入本次对话的图表目录」。这项设置只允许 Codex 在当前会话当天的图表目录内写文件。原 PDF 和论文工作目录保持只读。之前明确选过「只读」的用户可通过「＋ → 权限 → 文件访问范围」切换。旧版 Codex 不支持限定目录或图表目录不可用时，Verso 保持只读。

- 支持引用本机独立 HTML 文件的 Codex Visualize 图、已有的交互卡片、内嵌图片、公式与 Mermaid 图。插件不会为了回放而请求模型重新制图。
- 默认读取当前 Codex 存储目录下的 `visualizations/年/月/日/会话 ID/`，仅接受当前会话的 UTF-8 HTML 文件，大小上限为 1 MiB。移动、删除原文件或切换存储目录会影响回看。
- 如果本机装有 Visualize，图表优先使用它的本地样式，侧栏仍保持黑白。图表脚本在隔离框内运行，外部资源会被拦截。需要外部资源、云端组件或 Codex 专有操作的图可能不完整。放大、收起时保留当前交互状态，重开时从文件初始状态开始。
- Verso 使用自己的侧栏。ChatGPT 网页聊天记录、其他设备上的文件和完整 Codex 客户端界面均不会导入。

## 使用 ChatGPT 网页和桌面端

打开 PDF，在 Verso 右上角点地球图标。

- **ChatGPT 网页版**直接加载官网，输入、回答和图表都由网页控制。第一次使用可能需要在 Zotero 中单独登录或完成验证。如果登录受阻，点右上角的外开箭头在默认浏览器中继续。网页模式不自动上传 PDF，也不会填写或发送消息。划选 PDF 后，点「复制选段和页码」再粘贴到网页输入框。需要全文时请自行决定是否上传。
- **在桌面端打开此对话**使用 [官方对话链接](https://learn.chatgpt.com/docs/app/commands) 打开本机原窗口。需要已安装支持该链接的 ChatGPT 桌面版。没有当前对话或设置了独立的 Codex 存储目录时，此处提供新建桌面对话。
- **关联已有对话**接受网页地址栏的私人对话地址或桌面端的对话链接。网页打开具体对话后也可以直接点顶部的链条图标。每篇文献可保存一个原生对话地址，与本机对话记录分开。下次点地球图标，选择打开本文的对话。解除关联只移除本地地址。

原生模式只在主动打开时访问对应服务。Verso 不读取网页正文或登录凭据。网页会话由 Zotero 中的网站自行管理，与系统浏览器、Codex 登录分开。能否显示某张卡片取决于原会话、账号和客户端。这里不导入网页历史，不修改提示词，也不重新画图。

## 数据与权限

主对话关联保存在本机 Zotero 设置中。Verso 在 Zotero 数据目录下的 `verso/paper-chats.json` 保存文献和会话 ID 的对应关系、选段文字与 PDF 坐标，对话正文保存在 Codex。相同文件夹下的不同论文分开记录。旧版中没有留下文献关联的对话仍保存在原 Codex 目录中，可在 Codex 中查看。共享存储时，对已有会话的追问、归档和删除也会影响本机 Codex 中的同一会话。可在「设置 → Verso」指定独立存储目录。切换前先保存需要的对话和图表。

在 Verso 本机对话中，划词和打开浮窗不会提交问题。发送时，Codex 会收到问题、选中的文字、论文信息及相关 PDF 内容，并可能按权限读取本机 PDF。默认只可写入当前会话的图表目录。处理未发表或保密材料前，请确认能否把这些内容交给所选模型。

## 反馈与贡献

**你上一次读论文时，在哪一步不得不切到另一个窗口？** 欢迎[开一个 Issue](https://github.com/Em-perseon/zotero-verso/issues/new)，讲讲当时想弄懂什么、怎么做的、哪一步最费事。还没想好怎么改也可以。

- 遇到问题时，请附上系统、Zotero、Verso 和 Codex 的版本，以及最短复现步骤。分享截图和日志前请遮住本机路径、账号信息、私人对话和未发表的论文内容。
- 想一起改进？可以先看[已有讨论](https://github.com/Em-perseon/zotero-verso/issues)和[开发与验证](DEVELOPMENT.md)。欢迎提交 PR，修正文档、补测试或改进阅读体验。

Verso 是基于 [Zotero Codex](https://github.com/RTLiang/zotero-codex) 开发的独立项目，沿用其 Codex 接入和部分阅读功能。感谢上游贡献者。

[开发与验证](DEVELOPMENT.md) · [MIT 许可](LICENSE) · [上游版本和第三方声明](NOTICE.md)
