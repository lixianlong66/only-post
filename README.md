# Only Post

0.4.4 · Windows x64 本地接口调试客户端。Rust 负责桌面窗口、操作调度、持久化和 Agent HTTP API，WebView2 渲染内嵌界面，系统 curl.exe 执行 HTTP 请求。

## 本地项目

点击编辑器左上角的彩色图标，回到同一窗口的项目首页。可搜索、新建、收藏项目，切换网格或列表，按项目名排序，或查看最近访问的 10 个项目。移到卡片上点铅笔可重命名。点卡片进入项目，按 Esc 可返回当前项目。下次启动直接打开上一次的项目。

- 从单项目版本升级时，现有数据归入「默认项目」。从 0.3.0 升级时保留各项目及其名称。项目和模块是两级组织方式，一个项目可以包含多个模块。
- 在首页点「导入项目」或拖入 JSON，先输入新项目名，创建后再核对接口并确认导入。取消导入会保留空项目。向已有项目导入时，先进入项目再拖入文件。
- 每个项目有独立的接口、环境、目录、用例、模型、常用字段、历史和回收站。正在发送或保存的请求请等待完成后再切换。切换时保留未保存的接口草稿，返回项目时可继续编辑。草稿仅在当前进程内保留，退出前请逐个项目保存。
- AI 控制全局生效，切换或新建项目时保持开关状态和令牌，在项目卡片上点击复制按钮，将项目 ID 告诉助手。每次工具调用必须在 JSON 顶层传 projectId，可直接操作未打开的项目。

## 目录操作与布局

接口管理标题旁的图标从左到右为定位当前打开的接口、展开选中项和折叠选中项。定位会清除搜索和筛选，展开路径并滚动到已保存的接口。点击或右键选择目录后，可展开或折叠该分支。选中带用例的接口时，按钮控制用例列表。

- 右键接口目录，点「导入 OpenAPI JSON」，拖入文件或粘贴内容。目标模块和目录由右键位置确定。OpenAPI 3.1 新增接口直接放入该目录，保留标签，已匹配的子目录接口原地更新。匹配其他目录的接口时停止导入。模型在模块内共享，请核对同步预览。3.0 和 Swagger 2 按普通请求导入。
- 右键目录或单个已保存接口，点「导出 OpenAPI JSON」。目录范围包含子目录。可复制 JSON 或下载 openapi.json。导出使用已保存版本，分享前请检查示例和扩展字段。
- 请求地址左侧显示当前环境的前置 URL。点它管理环境，悬停可看完整值。填写完整 HTTP(S) 地址时划线表示不拼接前缀。
- 拖动列表右边界调整宽度，或聚焦分割线按左右方向键微调。宽度按项目保存，双击恢复默认。

## OpenAPI 3.1 与 Agent

在项目内直接拖入文件，或按 Ctrl + O 选择或粘贴 OpenAPI 3.1 JSON，选择模块，预览再应用。右键模块可导出 JSON。设计页可关联请求和响应的 JSON 模型，也可编辑 Operation。右键数据模型可查看引用。新导入的接口有默认用例，在测试用例页点击执行会向当前环境发送真实请求。仅导入和同步不会发请求。

直接使用本机 Agent HTTP API 的 42 个工具，详见 [调用说明和示例](AGENT-API.md)。用编程助手读取 Java 项目，分析 Controller、DTO 和 VO 后提交文档。无需手动传递令牌。助手需能访问本机会话文件和回环端口。

- 校验使用[官方 OpenAPI 3.1 Schema](https://spec.openapis.org/oas/3.1/schema/2025-11-23) 的本地副本，结合 JSON Schema Draft 2020-12 和内部引用检查。支持常用七种 HTTP 方法及本地 JSON Pointer 引用。同一模块内同一方法和路径只能对应一个 OpenAPI 操作。
- 原生同步范围为 3.1 JSON。未实现 YAML、外部引用、全部 Schema 方言和序列化规则。TRACE、路径级引用保留定义，不能直接执行。servers、security 等定义不会自动配置本机环境或鉴权。3.0、Swagger 2 仍按普通请求导入。
- 导出以接口定义为主，跳过快捷请求。旧接口可生成基础定义。客户端环境、测试用例、Mock 和手调参数不会完整导出，备份请保留工作区文件。原文档中的示例和扩展可能含敏感值。
- 首次启动前保存草稿，退出旧版并备份数据目录。新版自动迁移。

## SQLite 版升级与恢复

直接运行 only-post.exe，SQLite 已内置。需要 Windows x64、WebView2 Runtime 和系统 curl.exe。新旧版本共用 %LOCALAPPDATA%\OnlyPost 目录和单实例锁。升级前请保存草稿，退出所有版本，将数据目录复制到安全位置。请预留旧文件、自动备份、数据库和临时文件所需的空间。数据库、WAL、JSON 和备份均为明文，可能包含凭据与响应内容。

### 统一数据库

所有项目共用 %LOCALAPPDATA%\OnlyPost\only-post.db。项目名、收藏和最近访问记录保存在 projects 表。请求、详情、环境、模型、历史、常用字段和修订号等通过 project_id 隔离。相同接口 ID 可在不同项目中共存。新建项目只写入主库，切换项目不更换连接。运行时出现的 -wal 和 -shm 是同一个数据库的日志和共享内存文件。

- **0.3.0 多项目和 0.2.x 单库**。首次启动检测到版本 1 的 SQLite 库时，程序先通过 SQLite 备份接口读取快照，在同目录的临时库里合并数据，核对记录数、主从关联、设置、外键和完整性，再通过 SQLite 恢复接口一次性写回主库。完整旧库快照位于 before-unified-随机串 目录。带 incomplete 的目录和 migration-*.tmp 不可用作完整备份。预留旧库快照、合并临时库和写回事务的空间。
- 旧 projects.db 和 projects 子目录保留在原处。主库升级到版本 2 后，客户端不再读取或更新这些旧文件。请勿在同一数据目录中交替运行不同版本。旧版项目库缺失、损坏或未登记时，升级会停止并提示检查。请先保存现场，再从完整旧版备份补齐数据后重试。中断后重启会根据主库版本重试或直接使用统一库。
- **JSON 旧版或全新安装**。第一次启动先检查 only-post.db。无库时优先使用 workspace-v2.json，仅在 v2 不存在时读取 requests.json 和 settings.json。没有旧文件则初始化空工作区。有旧数据时，源文件保持原样，并另存一份到 before-sqlite-随机串 目录。
- 导入在同目录 migration-随机串.tmp 中完成。程序核对完整记录、配置、外键与数据库完整性后发布正式库。进程中断且未发布时，重新启动会使用新的临时文件重试。旧临时文件和重复备份可能仍留在目录中，确认新库正确后再处理。
- 正式库存在时不会重新合并 JSON。无法解析、版本不支持、迁移标记不完整或缺主库而残留日志时会提示错误。请先关闭程序，保留故障目录，再检查文件、磁盘空间和权限，或使用独立备份恢复。

### 备份与恢复

- 在项目编辑器顶部点「••• → 备份全部项目」。弹窗给出的 backup-随机串 目录内，only-post.db 包含**所有项目**和项目目录。workspace-v2.json 只包含**当前项目**同一时点的数据，用于兼容旧版。请把整个备份目录复制到安全位置。backup-incomplete- 开头的目录尚未完成。未保存的草稿、会话、锁和预览不会备份。
- **恢复全部项目**。退出客户端，整体改名保留现有 OnlyPost 目录，原位置新建空 OnlyPost 目录，仅放入完整备份中的 only-post.db。启动新版核对项目列表和数据。切勿直接复制运行中的主库或混用旧的 -wal、-shm、-journal 文件。
- **退回升级前的状态**。退出新版，保留现有目录，原位置新建空 OnlyPost，将 before-unified-随机串 下的完整旧库快照按原有目录层次放回，再用相应旧版打开。升级后的改动不会自动合入旧库。
- **单个项目兼容导出**。在对应项目中备份，退出并留存现有目录后，在新建的空 OnlyPost 目录中只放入 workspace-v2.json，可用支持 v2 的旧版打开，也可由新版重新迁移为默认项目。该文件不包含其他项目、项目目录和数据库内部修订号。

### 数据加载与限制

窗口与 Agent 共用后台命令队列。请求摘要与详情分开存储，用例、Mock、文件和未知扩展跟随单条请求详情。资源、协议连接、历史、回收站、环境、收藏按条保存，变量随环境保存，文档按模块保存。标签有本地改动时保留草稿，覆盖前会提示，提交时再检查版本。工作区有变更后需重新预览。

启动读取导航摘要、资源名称与轻量设置，正文按需加载。超过 500 条时默认折叠其他模块和部分目录，同一列表每次显示 100 条，可点「显示更多」。搜索仍覆盖全部摘要。普通编辑仅写变更行。OpenAPI 同步、导出、模型引用分析和关联刷新仍需在目标模块内计算，目录移动和模块改名也可能读取该模块的所有详情。超大模块的计算会让后续命令等待。HTTP 等待期间不持有数据库事务。完整备份、兼容导出、首次迁移和「导出接口 JSON」需要读取全部详情，请为大型文件预留内存。

## 拖入文件和常用字段

- 可将单个 UTF-8 JSON 文件拖到项目编辑器或「导入接口」弹窗。最大 16 MiB。载入后可继续编辑，点击「预览并检查」核对内容，再确认导入。其他弹窗打开时不会接收文件。按 Ctrl + O 也能选择文件或粘贴文本。
- 在 Cookies、Query、Headers 和 x-www-form-urlencoded 表格中输入参数名，按 ↑ ↓ 选择联想结果，Enter 应用，Esc 收起。点击参数名右侧星光按钮，可选择、添加、更新或移除常用字段。自定义字段保存在当前工作区，仅记录名称、类型和说明。选用时保留当前参数值。
- 拖动左侧手柄或聚焦手柄后按 Alt + ↑ ↓ 排序。表头可全选，星号标记必填。批量编辑支持逐行输入，Cookie 也可按分号分隔。取消勾选后该行不参与发送，保存后停用行及其值仍在接口详情和完整导出中，请勿在其中长期存放凭据。
- 「AI 命名」可直接选用离线规则建议。可选的模型生成功能使用本机 Ollama 的 127.0.0.1:11434 服务，客户端不自带模型。打开命名框时读取本地模型列表，点击「生成建议」才提交字段含义和参数位置。不会自动提交参数值、请求头或工作区变量。检查建议后点击「应用」。

## 日常使用

打开 only-post.exe，在左侧“＋”新建目录、HTTP 接口或快捷请求。目录可用 / 分层，右键重命名或移动。拖动已保存接口到目录可移动。顶部“•••”可以粘贴导入或复制导出 Only Post JSON 数组，包含请求头和用例。导入按目录、方法和 URL 跳过重复项。导出前请检查敏感内容。

- 文档预览汇总说明、标签、参数和响应示例。设计页可编辑名称、目录、状态、说明、示例和预期状态码。底栏文档模式和调试模式决定后续打开接口时默认显示的页面。
- 调试页可编辑 Query、Path、Header、Cookies、Bearer 和 Basic 认证，支持 none、form-data、x-www-form-urlencoded、JSON、XML、Text、Binary、GraphQL 和 msgpack。地址可填完整 URL 或 /api/users/{id}。右上角管理前置 URL 和字符串环境变量，用 {{name}} 引用。默认开发环境为 http://localhost:8080。
- Ctrl + N 新建接口，Ctrl + T 新开请求，Ctrl + D 复制，Ctrl + K 搜索，Ctrl + S 保存当前接口，Ctrl + Enter 发送。临时请求和接口定义共用当前标签的草稿。发送不会改写已保存定义。已保存的接口可以另存多组用例，载入用例时复用当前路径和方法。退出前请保存草稿。
- 前置操作支持每行 key=value 的临时变量。后置操作支持从 JSON 响应提取变量和断言，例如 userId=data.id 和 code=0。它们仅用于手动运行，不执行任意脚本。右侧按预期状态码校验，拖动中间分隔条改变高度。发送菜单支持生成 Bash cURL。
- 请求超时 1–30 秒，下载限制 4 MiB，按 UTF-8 文本显示。文件选择上限 4 MiB。Mock 在本机界面内模拟返回，不启动对外服务。自动化测试按顺序发送选中的请求并检查状态码，不含完整脚本引擎。
- 数据在 %LOCALAPPDATA%\OnlyPost\only-post.db 中明文保存，包含环境、用例、手动历史（最近 50 条）及界面删除的接口（最近 30 条）。Agent 删除直接生效，不进回收站。请求头和 URL 会出现在 curl 进程参数中。请避免长期保存凭据。新旧版共用数据目录，升级前建议备份。

## 新建和资源管理

左侧 + 打开两列新建菜单。Ctrl + O 导入常见 OpenAPI、Postman 和 Only Post JSON，Ctrl + I 解析常用 cURL 命令。不会执行命令或读取命令里的 @文件。

模块下的「数据模型」支持 JSON Schema 示例生成。「组件库」可复用请求头、Query、请求体和响应示例。Markdown 可编辑、预览和应用到接口说明。模块内的资源展开后可直接新建、编辑和删除。通过保存下拉菜单保存用例或将快捷请求转成正式接口。

WebSocket 支持文本收发。Socket.IO 支持 Engine.IO v4 WebSocket 文本传输和 JSON 事件。MCP 是 HTTP 调试目标，支持初始化、列出和调用工具，响应流需在请求超时前结束。SSE 受 WebView2 跨域限制。GraphQL 采用 JSON 负载。分享文档复制 Markdown 到本机剪贴板，不自动发布。底栏 Cookie 管理针对当前请求。请在切换版本前保存草稿并退出原客户端，同一数据目录只能同时打开一个实例。

## 让编程助手操作窗口

点击左下角 Only Post 打开“AI 自动维护接口和测试”，点击“复制提示词”，粘贴给能执行本机命令的编程助手并注明目标 Controller。提示词不包含真实令牌。客户端启动并成功打开项目后自动开启 AI 控制。手动关闭后，可点击弹窗“开启 AI 控制”重新授权。把同目录的 AGENT-API.md 路径给能执行本地命令的 AI。可把下面这段放进 Java 项目的助手指令中，按实际位置调整路径。

> 完成 Controller 的新增或修改后，按 D:\2-work\code\my\only-post\AGENT-API.md 调用本机 Only Post。按模块分组，先查询再新增或更新，保留已有鉴权头和人工示例。只管理接口，用户明确要求测试时再发送。

每次启动默认开启。可用 only-post.exe --disable-agent 本次启动时保持关闭。开启期间能读取本机连接文件的程序可查询所有已保存请求、修改、删除和实际发送请求。关闭会撤销令牌，已发出的请求可能继续执行。只向可信助手开放。客户端未内置模型，不会自行扫描 Java 代码。

## 构建和回归

Windows、Rust MSVC 工具链、WebView2 Runtime 和系统 curl.exe。运行 cargo build --release，产物在 target/release/only-post.exe。运行 cargo test 和 node smoke.mjs target/release/only-post.exe --openapi 可验证发布版，测试使用 Node 24、独立临时目录、临时 WebView2 调试端口和回环 HTTP 服务。
SQLite 版增加了迁移、冲突、回滚和降级回归。保留重构前 f5c4630 的 release 构建为 target/baseline/only-post.exe。使用 Node 24，性能测试另需 Python 3 读取 Windows 进程计数器。所有桌面脚本都使用合成数据、临时工作区与隔离的 WebView2 目录。性能脚本先生成旧版基线，再逐项核对新版的工具目录、读写结果和 OpenAPI 导出。

```powershell
cargo fmt --check
cargo test --target-dir target/core
cargo clippy --all-targets --target-dir target/core -- -D warnings
cargo build --release --target-dir target/core
node smoke.mjs target/core/release/only-post.exe --openapi
npm install --prefix target/protocol-test ws@8 socket.io@4
node reference.mjs target/core/release/only-post.exe --protocols --fields --directory --projects
node sqlite-test.mjs target/core/release/only-post.exe target/baseline/only-post.exe target/OnlyPost-0.3.0-Windows-x64/only-post.exe
node perf.mjs target/baseline/only-post.exe old 20
node perf.mjs target/core/release/only-post.exe new 20
node perf.mjs target/baseline/only-post.exe old 20 --writes
node perf.mjs target/core/release/only-post.exe new 20 --writes
node perf.mjs target/core/release/only-post.exe new 20 --switch
```
