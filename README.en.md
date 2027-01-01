# Verso for Zotero

[简体中文](README.md) · [Download v0.2.4](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/verso-0.2.4.xpi) · [50-second video](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4) · [Offline demo](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html) · [Feedback and credits](#feedback-and-credits)

**Return to a conversation from the sentence that started it.**

Ask Codex about the whole paper in Zotero, or select a few lines and choose **Ask** to start a separate discussion. When you come back, click the margin bubble to see the passage and your conversation together. Switch papers and the sidebar shows that paper’s chats.

[![A walkthrough of questions, PDF references, passage discussions and per-paper history in Zotero](docs/walkthrough.webp)](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4)

[Download the video · 50 seconds · 1080p · music](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Chapters.mp4) · [Try the offline Transformer demo](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html)

*Recorded in a Zotero test library on macOS with sample conversations. The walkthrough uses the local Codex CLI. You can link an existing ChatGPT conversation manually. Verso does not import your web history.*

## Quick start

1. Install [Zotero 10](https://www.zotero.org/download/) and the [Codex CLI](https://developers.openai.com/codex/cli/). This preview was tested on macOS. Windows and Linux have not been verified.
2. Download the [XPI from the release](https://github.com/Em-perseon/zotero-verso/releases/tag/v0.2.4). In Zotero, choose **Tools → Plugins → gear icon → Install Plugin From File** and select it.
3. Verso uses your existing Codex login. You can also sign in under **Settings → Verso**. Set the path to the Codex executable there if it isn't found.
4. Open a PDF in the main window. Expand the right sidebar and select the book icon. Ask a question about the paper or highlight a passage and choose **Ask**.

To try the interface without an account, download [the offline demo](https://github.com/Em-perseon/zotero-verso/releases/download/v0.2.4/Verso-Attention.html) and open it in a browser. Drag the divisor from 1 to 8 to see how scaling changes attention weights. Replies are simulated. The PDF margin controls require Zotero.

## How discussions work

- **Ask** starts a separate discussion about your selection. Click the page number to return to the text. The floating window is optional. Press Esc to dismiss it.
- **Add to main chat** puts a quote in the draft. Add several to compare them. Nothing is sent until you submit.
- **Margin bubbles** show the passage when hovered or focused. Click a bubble to resume the discussion or find the specific question in the main chat. A dotted bubble is an unsent draft. Closing the PDF tab discards unsent passage drafts. Verso's marks do not modify the PDF or create Zotero annotations.
- **History** switches between the current paper and chats linked to papers in your library. Selecting a chat from another paper switches to that paper.
- **Visualizations** can be reopened from the original local files. Moving the files or changing Codex storage may break playback. Verso does not ask for new charts automatically.

## Interactive example

![Reading notes and an interactive chart of attention weights in the Zotero reader](docs/reader.png)

*Zotero 10 on macOS. The example uses reading notes on [Attention Is All You Need](https://arxiv.org/abs/1706.03762), a simulated conversation and illustrative scores. Charts appear when Codex provides a supported visualization.*

## Data and permissions

The Codex CLI runs on your computer. Submitting a question can send your question, selections, metadata and PDF content to the configured model service. Check whether you can share a paper before submitting it. File writes are limited by default to the current chat's visualization directory when supported. The plugin falls back to read-only access otherwise.

Verso keeps paper and thread associations, selected text and PDF positions in Zotero preferences and the local Zotero data directory. Codex stores conversation content. Archiving or deleting a shared chat also affects that chat in Codex. The globe menu opens ChatGPT separately. Web history is not imported and PDFs are not uploaded automatically.

## Feedback and credits

**When did you last have to leave Zotero while reading a paper?** [Open an issue](https://github.com/Em-perseon/zotero-verso/issues/new) and tell us what you were trying to understand, what you did and where you got stuck. A real example is enough.

- For bugs, include steps to reproduce and the versions of Zotero, Verso, Codex and your operating system. Remove local paths, account details and private material from screenshots and logs.
- Pull requests are welcome, including documentation fixes and tests. See the [open issues](https://github.com/Em-perseon/zotero-verso/issues) and [development guide](DEVELOPMENT.md).

Verso is an independent adaptation of [Zotero Codex](https://github.com/RTLiang/zotero-codex). See the [MIT license](LICENSE) and [third-party notices](NOTICE.md).
