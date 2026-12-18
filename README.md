# Task Note

Task Note 是一个按项目整理待办的本地任务板。临时切去处理别的项目时，可以在任务里记下进度、下一步和对应的 AI 对话。回来点开任务，就能接着做。

![Task Note 网页版示例，时间条下方按项目排列任务](docs/images/board.png)

## 快速开始

安装 [Node.js](https://nodejs.org/) 24 或更新版本。macOS 桌面版还需要 Xcode 命令行工具，首次安装可运行 `xcode-select --install`。

```sh
git clone https://github.com/washing1127/task_note.git
cd task_note
npm ci
npm start
```

| 平台 | `npm start` 会做什么 | 仅构建 |
| --- | --- | --- |
| macOS | 编译并打开桌面应用 | `npm run build:macos` |
| Windows | 启动本地服务，用默认浏览器打开任务板 | `npm run build:web` |
| Linux | 启动本地服务，用默认浏览器打开任务板 | `npm run build:web` |

macOS 上也可以运行 `npm run start:web`。如果浏览器没有自动打开，访问 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。运行期间保留终端，按 Ctrl+C 停止服务。只启动服务可用 `npm run start:web -- --no-open`。

**桌面版与网页版各自保存数据。** Windows 和 Linux 目前提供网页版，没有原生安装包。网页数据存在当前浏览器的本地存储中。换浏览器、用户配置或端口后，看到的清单也会变。清除网站数据前，请先导出备份。

## 日常使用

- **安排任务**　每个项目占一行。点右侧加号新建任务，优先级高的排在左边。勾选完成后，任务会收进左侧的箱子。
- **调整时间**　添加预计完成时间后，任务会出现在顶部时间条上。拖动圆点可以按小时改期。悬停大圆点可展开列表，单独拖走其中一条。
- **记录进度**　点项目名或任务块进入详情。正文支持常用 Markdown 语法，也可以记录多个 Agent 的项目名、对话名和 ID。
- **找回任务**　点已完成项目的名称可以查看历史任务。误删的项目或任务可在「设置 → 回收站」中恢复，保留 10 天。
- **迁移清单**　在「设置 → 备份」中导出 JSON，再到另一端导入。导入会替换目标清单。备份包含项目、任务和正文，不包含回收站、主题文件和图片原件。

## macOS 桌面版

构建产物是 `dist/Task Note.app`，可以直接双击打开。修改源码后，先退出旧版，再运行 `npm start`。

默认数据目录为 `~/Library/Application Support/Task Note/`。

| 文件或目录 | 用途 |
| --- | --- |
| `board.sqlite` | 项目、任务、进度及同步记录 |
| `Notes/` | 每个项目和任务各有一个 Markdown 正文，可用默认应用编辑 |
| `Themes/` | 每个主题一个子目录，内含 `theme.css` |

需要粘贴图片时，先在 [PicGo](https://github.com/Molunerfinn/PicGo) 里配置图床并启动本地服务，再到「设置 → 图床」选择 PicGo.app。默认端口为 `36677`。「检查连接」只检查本机服务。开启后，粘贴到正文的图片会上传到当前图床，并在光标处插入 Markdown 图片链接。

## 让 Agent 更新任务

项目自带通过标准输入输出通信的 MCP 服务。桌面版和 MCP 默认读写同一个 SQLite 数据库。**MCP 无法读取浏览器本地存储中的清单。**

1. 先运行 `npm ci`。在 macOS 上运行 `npm run build:macos`，MCP 即可调用桌面程序同步 Markdown 文件。
2. 在仓库根目录运行下面两条命令，分别获取 Node 和 MCP 入口的绝对路径。

   ```sh
   node -p "process.execPath"
   node -p "require('node:path').resolve('mcp.mjs')"
   ```

3. 将两个路径填入 MCP 客户端的 `command` 和 `args`。支持 JSON 的客户端可参考 [配置示例](examples/mcp.example.json)。已有配置如果指向仓库根目录的 `mcp.mjs`，可以继续使用。

接入后可以对 Agent 说「帮我在个人网站项目的检查移动端任务里追加进度，首页已检查，下一步测试文章页」。追加进度会保留原文和完成状态。

开发时可通过 `TASK_NOTE_HOME` 指定独立数据目录。要让桌面程序和 MCP 共用测试数据，两个进程都要使用同一路径。

## 开发与测试

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 按当前系统构建。macOS 输出桌面应用，其他平台输出 `dist/web/` |
| `npm run start:macos` | 构建并打开 macOS 桌面版 |
| `npm run start:web` | 构建并启动仅监听本机的网页版，可用环境变量 `PORT` 改端口 |
| `npm run build:glass` | 在 macOS 构建带示例数据的玻璃效果预览，退出后重置 |
| `npm test` | 在临时目录测试 MCP 和网页资源。macOS 已构建桌面版时还会验证 Markdown 双向同步 |

```text
src/
  ui/          桌面版和网页版共用的界面、样式、图标和 Markdown 编辑器
  macos/       macOS 窗口、系统功能、Markdown 文件同步和应用图标
  mcp/         MCP 工具实现
  storage/     SQLite 初始化脚本
scripts/       平台选择、构建和本地网页服务
tests/         自动化测试
examples/      MCP 配置示例与玻璃效果预览
docs/images/   README 截图
mcp.mjs        MCP 客户端启动入口
```
