# Only Post

Windows 本地接口调试客户端。Rust 负责桌面窗口、操作调度、持久化和 Agent HTTP API，WebView2 渲染内嵌界面，系统 curl.exe 执行 HTTP 请求。

## OpenAPI 3.1 与 Agent

按 Ctrl + O 选择或粘贴 OpenAPI 3.1 JSON，选择模块，预览再应用。右键模块可导出 JSON。设计页可关联请求和响应的 JSON 模型，也可编辑 Operation。右键数据模型可查看引用。新导入的接口有默认用例，在测试用例页点击执行会向当前环境发送真实请求。仅导入和同步不会发请求。

直接使用本机 Agent HTTP API 的 42 个工具，详见 [调用说明和示例](AGENT-API.md)。用编程助手读取 Java 项目，分析 Controller、DTO 和 VO 后提交文档。无需手动传递令牌。助手需能访问本机会话文件和回环端口。

- 校验使用[官方 OpenAPI 3.1 Schema](https://spec.openapis.org/oas/3.1/schema/2025-11-23) 的本地副本，结合 JSON Schema Draft 2020-12 和内部引用检查。支持常用七种 HTTP 方法及本地 JSON Pointer 引用。同一模块内同一方法和路径只能对应一个 OpenAPI 操作。
- 原生同步范围为 3.1 JSON。未实现 YAML、外部引用、全部 Schema 方言和序列化规则。TRACE、路径级引用保留定义，不能直接执行。servers、security 等定义不会自动配置本机环境或鉴权。3.0、Swagger 2 仍按普通请求导入。
- 导出以接口定义为主，跳过快捷请求。旧接口可生成基础定义。客户端环境、测试用例、Mock 和手调参数不会完整导出，备份请保留工作区文件。原文档中的示例和扩展可能含敏感值。
- 首次使用新版前保存草稿并退出旧版，建议备份 %LOCALAPPDATA%\OnlyPost。无 workspace-v2.json 时从旧 requests.json 和 settings.json 载入，首次写入生成新工作区。旧文件保留，新旧版后续修改不互通。

## 日常使用

打开 only-post.exe，在左侧“＋”新建目录、HTTP 接口或快捷请求。目录可用 / 分层，右键重命名或移动。拖动已保存接口到目录可移动。顶部“•••”可以粘贴导入或复制导出 Only Post JSON 数组，包含请求头和用例。导入按目录、方法和 URL 跳过重复项。导出前请检查敏感内容。

- 文档预览汇总说明、标签、参数和响应示例。设计页可编辑名称、目录、状态、说明、示例和预期状态码。底栏文档模式和调试模式决定后续打开接口时默认显示的页面。
- 调试页可编辑 Query、Path、Header、Cookies、Bearer 和 Basic 认证，支持 none、form-data、x-www-form-urlencoded、JSON、XML、Text、Binary、GraphQL 和 msgpack。地址可填完整 URL 或 /api/users/{id}。右上角管理前置 URL 和字符串环境变量，用 {{name}} 引用。默认开发环境为 http://localhost:8080。
- Ctrl + N 新建接口，Ctrl + T 新开请求，Ctrl + D 复制，Ctrl + K 搜索，Ctrl + S 保存当前接口，Ctrl + Enter 发送。临时请求和接口定义共用当前标签的草稿。发送不会改写已保存定义。已保存的接口可以另存多组用例，载入用例时复用当前路径和方法。退出前请保存草稿。
- 前置操作支持每行 key=value 的临时变量。后置操作支持从 JSON 响应提取变量和断言，例如 userId=data.id 和 code=0。它们仅用于手动运行，不执行任意脚本。右侧按预期状态码校验，拖动中间分隔条改变高度。发送菜单支持生成 Bash cURL。
- 请求超时 1–30 秒，下载限制 4 MiB，按 UTF-8 文本显示。文件选择上限 4 MiB。Mock 在本机界面内模拟返回，不启动对外服务。自动化测试按顺序发送选中的请求并检查状态码，不含完整脚本引擎。
- 数据在 %LOCALAPPDATA%\OnlyPost\workspace-v2.json 中明文保存，包含环境、用例、手动历史（最近 50 条）及界面删除的接口（最近 30 条）。Agent 删除直接生效，不进回收站。请求头和 URL 会出现在 curl 进程参数中。请避免长期保存凭据。新旧版共用数据目录，升级前建议备份。

## 新建和资源管理

左侧 + 打开两列新建菜单。Ctrl + O 导入常见 OpenAPI、Postman 和 Only Post JSON，Ctrl + I 解析常用 cURL 命令。不会执行命令或读取命令里的 @文件。

模块下的「数据模型」支持 JSON Schema 示例生成。「组件库」可复用请求头、Query、请求体和响应示例。Markdown 可编辑、预览和应用到接口说明。模块内的资源展开后可直接新建、编辑和删除。通过保存下拉菜单保存用例或将快捷请求转成正式接口。

WebSocket 支持文本收发。Socket.IO 支持 Engine.IO v4 WebSocket 文本传输和 JSON 事件。MCP 是 HTTP 调试目标，支持初始化、列出和调用工具，响应流需在请求超时前结束。SSE 受 WebView2 跨域限制。GraphQL 采用 JSON 负载。分享文档复制 Markdown 到本机剪贴板，不自动发布。底栏 Cookie 管理针对当前请求。请在切换版本前保存草稿并退出原客户端，同一数据目录只能同时打开一个实例。

## 让编程助手操作窗口

点击左下角 Only Post 打开“AI 自动维护接口和测试”，点击“复制提示词”，粘贴给能执行本机命令的编程助手并注明目标 Controller。提示词不包含真实令牌。点击弹窗“开启 AI 控制”，或在未运行时用 only-post.exe --enable-agent 启动。把同目录的 AGENT-API.md 路径给能执行本地命令的 AI。可把下面这段放进 Java 项目的助手指令中，按实际位置调整路径。

> 完成 Controller 的新增或修改后，按 D:\2-work\code\my\only-post\AGENT-API.md 调用本机 Only Post。按模块分组，先查询再新增或更新，保留已有鉴权头和人工示例。只管理接口，用户明确要求测试时再发送。

控制默认关闭。开启期间能读取本机连接文件的程序可查询所有已保存请求、修改、删除和实际发送请求。关闭会撤销令牌，已发出的请求可能继续执行。只向可信助手开放。客户端未内置模型，不会自行扫描 Java 代码。

## 构建和回归

Windows、Rust MSVC 工具链、WebView2 Runtime 和系统 curl.exe。运行 cargo build --release，产物在 target/release/only-post.exe。运行 cargo test 和 node smoke.mjs target/release/only-post.exe --openapi 可验证发布版，测试使用 Node 24、独立临时目录、临时 WebView2 调试端口和回环 HTTP 服务。