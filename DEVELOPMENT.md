# 构建和验证 Verso

在项目根目录运行以下命令。需要 Node.js 22 或更新版本、npm、zip 和 unzip。

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
npm run demo
unzip -t dist/verso-0.2.4.xpi
```

安装包和离线演示都在 `dist/`。用浏览器打开 `dist/Verso-preview.html`，可测试历史切换、选句、追问、拖动和放大。演示使用实际侧栏和图表组件，Codex 响应为模拟数据。

## 在 macOS 上验证真实插件

安装 Zotero 10 和 Codex CLI，确保终端可以找到 `codex`。在同一终端运行下列命令。验证脚本单独启动 Zotero，使用一次性的资料库、配置和 Codex 存储目录。不要把路径指向日常使用的资料库。

```sh
run="$PWD/output/verification/$(date -u +%Y%m%dT%H%M%SZ)"
node scripts/native/control.mjs launch --run "$run" --fixture visual
node scripts/native/control.mjs visual --entry reader --run "$run"
node scripts/native/control.mjs cleanup --run "$run"
```

如果验证中途停止，仍要执行最后一行关闭测试实例。运行期间保持源码不变。测试脚本用本地构建的 XPI 和合成的历史记录，检查整栏布局、调整窗口高度、切回文献信息、保留草稿和图表状态、划词浮窗、拖动、右栏收起后展开、Esc 收起、页边气泡恢复草稿、加入主对话和历史回看。脚本不会发送模型请求或执行账号授权。原始日志和截图保存在被 Git 忽略的 `output/`，其中可能含本机路径。

## 修改代码

- 原生会话入口在 [content/native-chat.js](content/native-chat.js)。只保存主动关联的会话地址。官网在独立的远程内容浏览器中运行。保持网站登录、消息和图表由官网处理。

- 修改 Codex 连接和账号流程时，编辑 [src/codex-client.ts](src/codex-client.ts)。TypeScript 编译产物由构建脚本生成。
- 修改论文选择、对话关联和消息顺序时，编辑 [content/sidebar.js](content/sidebar.js)。会话筛选和数据转换在 [src/protocol.ts](src/protocol.ts)。
- 修改原图回放时，编辑 [content/visualize.js](content/visualize.js)。只解析助手回答中独占一行的 Visualize 引用。保留目录校验、沙箱和网络限制。
- 修改样式时，编辑 [content/style.css](content/style.css) 和 [content/visualize.css](content/visualize.css)。

## 发布检查

- 正式包和本地预览版使用同一标识 `verso@zotero.local`，安装新版可以保留已有设置。独立分发的派生项目请同时更换插件标识和更新地址，以免收到本项目的更新。
- 修改 `manifest.json`、`package.json` 和 `package-lock.json` 中的项目版本。按前面的步骤执行检查、测试、打包和独立资料库验证。
- 在干净目录重新构建。用 `shasum -a 256` 核对 XPI，并将版本、下载地址、摘要和兼容性写入 [updates.json](updates.json)。格式参见 [Zotero 更新清单说明](https://www.zotero.org/support/dev/zotero_7_for_developers#updaterdf_updatesjson)。
- 在 GitHub Release 中提供 XPI、`Verso-preview.html` 和校验文件。验证公开下载与本机构建一致。请勿上传真实资料库、验证日志、Codex 存储目录或私人对话。
