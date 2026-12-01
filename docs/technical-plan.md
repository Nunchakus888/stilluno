# Stilluno 静一技术方案与开发计划

版本：v1.0 方案基线，实施进度见 [开发状态](implementation-status.md)

日期：2026-12-01

适用范围：普通、未受监管、未越狱的个人 iPhone；部署目标 iOS 26.0 及以上。

交付状态：本文为技术方案基线；当前代码、已执行检查和剩余验证见 [开发状态](implementation-status.md)。覆盖率、后台更新一致性、分发批准与运营成本需要分别验收。

## 1 产品决策

产品定位为“常用 App 的广告过滤与持续适配服务”。用户安装一个 App，首次按 iOS 要求启用系统过滤，日常只使用启停、检查更新和问题反馈。

核心资产是有来源、有验证记录、可撤回的规则，以及让规则可靠生效的维护体系。密集配置留在内部，收费对应实际覆盖、持续修复、兼容性和恢复能力。规则条数、配置数量和公共黑名单规模不作为核心卖点。

首版采用一个经过审核的全局规则集，优先验证 5 个目标 App 的独立开屏广告请求。支持清单列出已测试 App、版本、场景、时间和限制。它是效果证据，不是系统按 App 隔离拦截的开关。

### 1.1 首版范围

| 项目 | v1 决定 |
| --- | --- |
| 核心引擎 | Apple NEURLFilter 系统 URL 过滤 |
| 用户配置 | 一次启用引导；全局暂停和恢复 |
| 规则 | 我方维护的单一正式规则集 |
| 更新 | 签名发布；受系统调度的周期拉取；前台检查更新 |
| 支持说明 | 已测试的 App 和场景目录，标明已知限制 |
| 反馈 | 用户主动提交问题和必要诊断，截图可选 |
| 付费 | 内测免费；正式收费前接入 StoreKit 与服务端权益验证 |
| 后续研究 | 自定义白名单、个性化规则集、Safari 专项增强、iOS 27 解析优化 |

首版不提供代理节点、MITM 解密证书、任意远程脚本、用户订阅链接编辑器、跨 App 录屏或自动点广告。系统网络过滤不能删除其他 App 的本地缓存广告，也不能把混合响应中的广告字段单独剪掉；这些情况要在支持目录中如实说明。

### 1.2 本次对上一轮设想的修正

- 临时放行收紧为全局暂停；局部白名单覆盖不能凭 UI 设计就成立。
- 按 App 管理收紧为支持范围与测试记录；App 标签不构成引擎执行作用域。
- 自动维护是正式版交付目标；必须实现真实的下载、校验、双端数据更新和缓存处理，不能只保存一个“每日更新”设置。
- 不展示缺少系统数据来源的“今日拦截广告次数”。

## 2 平台能力与边界

NEURLFilter 对 WebKit、URLSession 发出的 URL 请求执行判断；其他网络实现需要应用主动接入参与 API。不能据此承诺覆盖所有广告 SDK。它支持普通个人设备，App 本身不在逐请求过滤路径中执行，也不需要通过安装根证书来获取 HTTPS 内容。[S01][S02]

| 能力或约束 | 已核实情况 | 工程决定 |
| --- | --- | --- |
| 系统 URL Filter | iOS 26.0+ | 以 26.0 能力为共同基线 |
| 自定义 URL 解析配置和解析正则 | iOS 27.0+；不是任意规则正则引擎 | v1 固定默认解析行为，不把 27 的能力写入 26 基线 |
| 规则通配符、正则 | Bloom/PIR 集合不直接支持 | 不支持的来源规则拒绝编译，不静默转成整域封禁 |
| 周期更新 | prefilterFetchInterval 最短 45 分钟，实际执行允许偏差 | 默认设计为每 6 小时检查；不得承诺秒级推送 |
| 本地查询缓存 | PIR 会缓存查询结果 | 数据变更时处理 resetPIRCache |
| PIR 参数缓存 | 重处理、分片或加密参数变化可能改变参数 | 配合 refreshPIRParameters，实测更新顺序 |
| URL 报告 | iOS 27 的 reportEndpoint 仅对受监管设备生效 | 普通消费者版不启用；不据此实现逐条命中日志 |
| 目标 App 识别 | Manager 的 appBundleIdentifier 是过滤器本身 | 不自动扫描其他 App 的安装状态或版本 |

来源：[S01][S03][S04][S05][S06][S07]。

### 2.1 URL 规则的实际语义

Apple 会把请求转换成多个 sub-URL 键，再与过滤集合比较。例如 `https://api.example.com/ads/startup?id=1` 会涉及域、路径及其他组成部分的组合。一个集合键不应被产品或编译器误称为严格的“只匹配这一条完整 URL”。

规则输入明确使用 `apple_suburl` 类型与 `apple-ios26-default-v1` 引擎配置。主机名需使用一致的 Punycode 表示；不能把整个 URL 都转为小写，因为路径和查询值可能区分大小写。query 排序、百分号编码、尾斜线、端口、父域和父路径关系都用固定用例与真机验证。[S01][S08][S09]

首版只处理能够完整表达并验证的拒绝键。QX 的响应改写、脚本、带上下文修饰符的浏览器规则不能原样转换。删除一个拒绝键也不代表放行某个请求：更宽的父域、父路径规则可能仍然匹配。

### 2.2 分发约束

开发签名版可以通过 Xcode 直接测试服务。App Store 和 TestFlight 分发还需要完成 Apple OHTTP relay 的接入验证；开发机能跑通不等于可分发。[S10]

服务地址采用固定 HTTPS 子域，例如 `pir.example.invalid`、`issuer.example.invalid`、`gateway.example.invalid`，这里均为占位符。系统的 PIR/issuer 地址不要带 `/datasets/v123` 等自定义路径；26.4 已取消此类路径支持。Apple 当前文档预告 27.3 将强制主 App 的 Info.plist 声明静态服务地址，并移除 NEURLFilter 的用户 tier key 选择；设计从一开始遵守这些约束。[S10][S11]

上述限制不影响 CDN 使用 `/releases/<release-id>/bloom.plist` 这样的静态工件路径。PIR 业务数据版本通过官方参数和服务端兼容机制处理，不通过偷偷替换系统服务地址处理。

## 3 总体架构

架构分为规则维护、工件分发、系统过滤和付费授权四部分。

```mermaid
flowchart TD
    R["规则源码与验证记录"] --> B["同源编译与发布审核"]
    B --> C["签名工件 CDN"]
    B --> P["PIR 数据服务"]
    C --> E["iPhone 过滤扩展"]
    E --> S["iOS URL 过滤器"]
    S -->|"需进一步判断"| O["Apple OHTTP 中继"]
    O --> P
    P -->|"加密结果经中继返回"| S
    S --> D["系统允许或阻断"]
```

规则维护产生同一版本的本地预筛数据和 PIR 数据库。手机下载的是经过编译、校验的工件，并由系统执行过滤。App 不下载并执行任意 JavaScript，也不把手机的全部业务流量代理到我们的服务器。

正常请求若被本地预筛明确判定不在过滤集合，系统可直接放行；可能匹配的请求再进行 PIR 查询。Bloom 命中只是进一步查询条件，不能当成最终阻断，更不能当成广告消失的证据。[S08][S09]

PIR 查询通过隐私保护机制完成；但这不代表整个产品完全不涉及个人数据。购买验证、CDN 请求、反馈截图和运维日志分别需要自己的最小化设计。

### 3.1 技术栈与职责

| 模块 | 选择 | 职责 |
| --- | --- | --- |
| 主 App | SwiftUI、StoreKit 2、CryptoKit | 首次启用、状态、暂停、更新、购买、反馈 |
| 系统扩展 | NEURLFilterControlProvider | 获取可信 Bloom 工件并交给系统 |
| 共享模块 | Swift Package、App Group、必要的 Keychain 访问组 | 数据契约、验证、不可变版本存储、状态协调 |
| 规则工具 | TypeScript、Node.js、JSON Schema | 来源登记、受限语义校验、差异报告、发布编排 |
| Apple 格式工件编译 | Node/TypeScript 实现，对照 Apple 官方示例和 golden 数据 | 同源生成 Bloom 与 PIR 输入；官方与真机互通仍需验证 |
| PIR 核心 | Swift、Apple HE/PIR 开源组件 | 协议与加密查询；不自行设计密码学协议 |
| 权益控制面 | 小型 Node.js/TypeScript 服务 | StoreKit 交易验证、授权凭据、反馈入口 |
| 运行环境 | Docker Compose 起步、对象存储/CDN | 原型与初期部署；按实测负载扩容 |
| 持久状态 | 控制面单实例可先 SQLite；生产容量阶段再决定 PostgreSQL | 权益映射、令牌状态、处理记录；不存浏览历史 |
| CI | Linux 规则校验任务＋macOS 工件与 App 构建任务 | 可复现编译、测试、受限签名、发版 |

利用现有 TS/Node/Python 能力构建规则工具和控制面，把 iOS 系统扩展保持为小型原生模块。无需为了复用 Web UI 给网络扩展额外引入跨平台层。

生产前必须完成单机故障、密钥持久化、重启恢复和峰值资源验证；Docker Compose 是部署起点，不代表已经满足服务可用性要求。

## 4 开源复用方案

建议新建自有工程，选择性复用 Phosphor 的客户端组件与 Apple 官方协议实现。保留上游许可证与来源记录；不要直接打包未经核验的内置规则或依赖作者私有部署脚本。

### 4.1 固定核查基线

| 项目 | 固定版本或参考 | 复用决定 |
| --- | --- | --- |
| Phosphor | `5279b196045f6a584b126a4e94437f5539ec8f33` | MIT；选择性复用系统接入、状态与 UI 结构，重新命名 |
| apple/pir-service-example | `00d107f46d587a889f0d5555034c02b8a71e2bdb` | Apache-2.0；协议与后端参考，补齐生产工程 |
| Apple SimpleURLFilter / BloomFilterTool | 官方示例下载 | 第一次下载后记录包哈希和许可，建立编译一致性基准 |
| apple/swift-homomorphic-encryption | 官方仓库 | Apache-2.0；由服务端锁文件确定实际依赖版本 |
| apple/app-store-server-library-node | 官方仓库 | MIT；正式计费阶段用于交易与通知验证，届时锁定版本 |
| AdGuard 规则与工具 | 仅作为格式和运营流程参考 | 各仓库及名单独立核验许可；v1 不直接复制完整名单 |

来源：[S12][S13][S14][S15][S16]。未锁定的辅助依赖在首次构建时固定版本并纳入软件物料清单，不能将 `main` 当作可复现依赖。

### 4.2 Phosphor 已核查的缺口

| 观察到的实现 | 影响 | 我方动作 |
| --- | --- | --- |
| 用户新增规则只更新本地 Bloom；服务端脚本另外离线构建数据 | 新规则不在 PIR 中时不会按预期阻断 | 单一正式规则集，同源编译两个工件 |
| 允许规则从本地字符串集合中删除 | 不能保证严格白名单；父键和 Bloom 假阳性可能仍触发远端命中 | v1 全局暂停，局部允许后续研究 |
| 扩展读取本地 prefilter 文件，没有远程下载 | 系统定期取本地数据不等于自动取得最新规则 | 重写可信工件更新器 |
| PIRAuthenticationToken 从 Info.plist 读取 | 分发给所有人的共享凭据不构成可靠付费边界 | 服务端核验权益，发行单独用户凭据 |
| 部分服务端部署与更新脚本在作者本地 git-ignore 目录 | 仓库不能完整复现生产环境 | 建自己的可复现部署与更新工具 |
| Bloom 数据和 metadata 分别写入 | 单文件原子性不等于跨文件、跨进程一致性 | 不可变目录加单一 active 指针 |
| 定时暂停到期在再次打开 App 时恢复 | 不能保证准点后台恢复 | 首版手动暂停/恢复 |

源码依据：[S17][S18][S19][S20][S21]。这些结论来自固定提交的静态检查，编译与真机行为在 P0 继续验证。白名单的概率与父键风险是根据系统匹配机制作出的工程推论。

Apple 自己也明确说明 `pir-service-example` 是功能性示例，不应原样用于生产。需要补鉴权、资源限制、密钥轮换、监控、升级和兼容策略。[S13]

### 4.3 复用边界

复用 `FilterManagerService`、扩展入口、状态观察及部分 SwiftUI 组织方式；每项纳入自己的测试和授权清单。Bloom 算法优先与 Apple 工具对齐，不另造未经一致性验证的实现。

新建规则模型、来源登记、签名发布、更新状态机、服务端权益、生产配置与反馈闭环。所有内置第三方数据单独建立授权依据；代码采用 MIT 不会自动使其中第三方名单获得同样的许可证。

## 5 规则产品的组成

一条可收费维护的规则记录包括：为什么阻断、匹配什么、来自哪里、在哪些场景验证过、哪些正常请求必须放行、何时复测、谁批准发布。

随附 `schemas/rule-record.schema.json` 定义机器可验证的数据结构。它约束字段和状态；无法仅凭 JSON Schema 证明规则真实有效、取得授权或不存在业务误拦。

### 5.1 规则来源

1. 自建受控测试域名和开发夹具，用于引擎验证。
2. 自己研究并记录的广告端点规则，保留证据和审核记录。
3. 许可清晰、能保留原有语义的上游数据，固定到内容哈希或提交。

上游抓取和变化检测可以自动化，但变更先进入候选集。任何不支持的匹配修饰符、rewrite、脚本、过宽域名和来源不清的内容都不能直接进入正式编译。

不要求用户上传浏览历史来维护规则。漏拦研究优先使用维护者自己的测试设备、测试账号、可合法使用的规则资料和用户主动提供的最小问题信息。

### 5.2 受限输入与语义检查

- `scope` 固定为 `global`。
- `engineProfile` 固定为 `apple-ios26-default-v1`，所有正式规则使用同一解析配置。
- `testedApps` 只描述测试对象，不能被编译器解释成进程隔离条件。
- 候选、已验证、已退役状态分开；只有审核、许可和证据满足要求的已验证规则进入正式版本。
- 保留必须拒绝与必须允许的固定 URL 用例；移除一条规则后重新执行父域和父路径检查。
- 拒绝公共后缀、过宽业务主域、未解释的登录或支付域名封禁；确有必要时另行复核。
- 不将 URL path/query 全部小写，不任意排序查询参数或解码后重编码。
- 对 ABP/QX 格式只导入完整支持的语义，剩余内容输出错误报告。

### 5.3 生命周期

```mermaid
flowchart TD
    A["来源快照"] --> B["候选规则"]
    B --> C["许可与语义检查"]
    C --> D["URL 用例与真机回归"]
    D --> E["人工批准"]
    E --> F["同源构建和签名"]
    F --> G["测试环境验证后发布"]
    G --> H["反馈和复测"]
    H --> B
```

Agent 可帮助归类反馈、检查来源变化、生成候选规则与回归清单。正式规则发布由可审计的确定性流程和维护者批准控制；模型不得在生产设备的逐请求过滤路径上临时决策。

## 6 客户端设计

### 6.1 三个页面

| 页面 | 内容 | 约束 |
| --- | --- | --- |
| 保护 | 启用状态、暂停/恢复、最后检查时间、需要处理的问题 | 状态来自系统真实配置；不生成虚构的拦截计数 |
| 支持范围 | App/版本/场景、最后测试时间、已知限制 | 用户可以查看和筛选；不是按 App 开关 |
| 帮助与设置 | 检查更新、恢复购买、隐私、反馈、诊断导出 | 高级版本信息放在诊断区，不增加首次使用负担 |

首次使用：说明覆盖范围与隐私 → 准备并验证初始过滤工件、确认服务授权 → 按系统要求启用 → 用受控探针检查状态 → 显示可用或可解释的问题。未取得系统授权时，不能只凭 App 内开关显示已启用。

### 6.2 客户端状态机

定义自己的 `ProtectionState`，不要把它误写成 Apple 原生枚举：

- `notConfigured`：尚未完成系统设置。
- `preparing`：初始化数据或协调更新。
- `enabled`：系统过滤启用，必要的状态检查完成。
- `paused`：用户主动关闭。
- `degraded`：更新或服务出现问题；显示实际影响。
- `needsAttention`：首次数据、授权或配置无法满足启动要求。

保存 `desiredEnabled` 表示用户意愿。更新期间用户点了暂停，更新完成不能擅自重新启用。所有启停、购买变化和更新动作由同一状态协调器串行处理，避免不同任务互相覆盖。

`shouldFailClosed=false`：无法做出过滤判断时优先放行，避免 PIR 故障造成正常联网不可用。该设置不等于清除所有旧缓存，也不能自动修复错误规则。[S22]

### 6.3 本地存储与更新边界

- 主 App 与扩展共享已验证工件，不共享整套待解析的远程规则列表。
- 下载到临时目录，验证签名、哈希、长度和参数后移入不可变版本目录。
- 数据与 metadata 以一个版本目录保存；最后原子替换 `active.json` 指针。
- 主 App 与扩展采用明确的单写者/跨进程协调方式，不能只依赖单进程 actor。
- 读取者先取得同一 active 记录，再读取该不可变目录；保留仍可能被系统使用的文件与上一可用版本。
- 认证秘密使用 Keychain 等合适存储，不把共享生产令牌编进 Info.plist。
- 初次 fetch 必须返回有效 Bloom；后续无更新时可以返回 nil。[S23]

内存与下载限额以真机测量为准。初版可先给 manifest 64 KiB、Bloom 1 MiB 的保守软件上限，作为工程保护而非 Apple 官方上限；需要更多规则时先做资源测试再调整。大文件采用流式下载及系统支持的文件形式，避免扩展进程持有多份完整数据。

## 7 发布与更新协议

### 7.1 同一个源数据产生两套执行工件

每个发布版本至少包含：规范化键集合、Bloom、PIR 输入及处理产物、支持目录、测试报告、依赖与来源快照、签名 manifest。所有内容对应同一次构建输入。

Apple 工具会由同一输入生成 Bloom 和 PIR 数据输入，但不能自动完成我们的授权复核、上线流程与跨端一致性验证。[S08]

v0.1 的 Bloom 工件由 Node/TypeScript 编译器按 Apple 官方示例实现并与示例 golden 数据对照，包含 data、itemCount、falsePositiveTolerance、murmurSeed、bitCount、byteCount、hashCount。它不是本环境运行 Apple CLI 的输出；与系统实际拦截的互通仍需真机验证。经校验工件的 SHA-256 可作为 prefilter tag。

CDN 路径示意：

```text
/channels/stable.json
/releases/<release-id>/manifest.payload.json
/releases/<release-id>/manifest.sig
/releases/<release-id>/bloom.plist
/releases/<release-id>/catalog.json
```

这是我们自己的发布协议，不是 Apple API。随附 manifest schema 的 PIR 发布引用仅供运维追踪；客户端拿到 manifest 不代表系统已经使用同版本 PIR 数据。

### 7.2 信任与防回放

- 使用独立签名文件验证 manifest 原始字节，避免 JSON 重排造成签名歧义。
- 建议 Ed25519；App 内置公钥，私钥保存在受限签名环境。普通拉取上游的 CI 不接触签名私钥。
- 客户端先验签，再进行 schema、引擎配置、最小客户端版本、工件哈希、字节数与地址白名单检查。
- 签名正确不代表任意服务地址可以变更。PIR/issuer 保持编译配置中的固定主机；CDN 重定向也要检查允许的来源。
- 记录已接受的单调 sequence，拒绝旧版重放；恢复旧规则内容时发布更高 sequence 的修正版。
- 未知签名 key、缺失文件或校验失败不覆盖已知可用版本。首次初始化失败则显示未就绪。
- 实际 key 轮换、签名格式、离线时钟与工件过期策略在安全验收中单独覆盖。

### 7.3 跨端切换必须通过 P0 验证

公开 API 没有提供“Bloom tag 与 PIR datasetId 的分布式原子事务”。Apple 服务示例保留旧参数对应的数据库，旧客户端可能继续查询旧数据。[S13] 因此不能把如下步骤写成未经验证的强一致保证。

首阶段采用受控前台更新：

1. 一次构建产生候选客户端工件与 PIR 数据，所有哈希和测试结果可追溯。
2. 独立测试 Bundle ID、固定测试主机和测试数据集验证完整链路。
3. 生产服务端准备新数据，同时按已验证的策略保留旧参数兼容能力。
4. 用受控允许/拒绝端点验证新旧数据与服务重启后状态。
5. 发布签名客户端工件，先下载到 staging。
6. 客户端协调启停、`refreshPIRParameters()`、`resetPIRCache()` 和 Bloom 切换，真实顺序由 P0 测试确定。
7. 恢复用户期望的状态；进行受控端点检查，记录能观察到的状态。
8. 检查 N/N−1 混用、离线回归、误拦撤销、服务重启，再逐步开放后台自动更新。

不能把所有网络失败都当成“阻断成功”。拒绝探针要结合可达性对照、可区分的错误和服务端受控测试记录判断。探针不读取用户其他 App 的浏览内容。

### 7.4 后台自动更新的正式版闸门

周期拉取目标是让用户无需长期手动维护。必须验证扩展运行时的资源限制、网络获取、缓存/参数协调权限以及多进程写入。如果扩展上下文无法完成安全更新，原型只能后台预下载、前台应用，并清楚标明限制；不能提前宣传完整自动维护。

系统允许的最短抓取间隔为 45 分钟，实际调度可以偏移。[S04] v1 计划每 6 小时检查，前台另提供检查入口。后台任务与推送均不作为准点执行保证。

### 7.5 撤回与用户恢复

撤回包括停止分发问题版本、发布更高 sequence 的修正版、处理 PIR 兼容数据与缓存、引导用户前台刷新。不能保证所有在线或离线设备同时切换。

严重误拦时，最直接的用户恢复手段是全局暂停。旧数据库保留窗口依据实际客户端兼容测试与容量测量决定，不能假设保留 N−1 或固定七天一定覆盖长期离线设备。

v1 灰度采用独立测试环境和完整配置。不要在同一正式 PIR 主机后随机给请求分配不同规则库，也不要为灰度把用户身份加入匿名 PIR 查询。

## 8 后端与付费鉴权

### 8.1 最小服务边界

| 服务 | 处理内容 | 不能混入的内容 |
| --- | --- | --- |
| 规则 CDN | 签名 manifest、Bloom、支持目录 | 私钥、凭据、用户浏览记录 |
| 权益控制服务 | StoreKit 交易核验、购买恢复、授权状态 | 用户的逐条访问 URL |
| Privacy Pass issuer | 验证用户凭据并发行匿名 token | 将购买身份附加到 PIR 查询 |
| OHTTP gateway 与 PIR | 加密查询、匿名授权验证、返回结果 | 可识别用户的购买 ID 或广告 URL 日志 |
| 反馈服务 | 用户主动提供的最小故障信息 | 默认抓取 Cookie、请求体或完整网络历史 |

控制面与数据面可在初期共用物理机器，但保留进程、日志和权限边界。OHTTP gateway 需要符合 Apple onboarding 的 HTTP/2 和 HTTPS 要求。[S10]

### 8.2 购买流程

内测阶段使用明确标记的测试授权。生产收费前：

1. 客户端使用 StoreKit 2 获取经验证的交易或恢复购买。
2. 控制面再次验证签名、环境、bundle ID、产品 ID、交易状态及适用权益。
3. 使用 Apple 官方 Node 服务库处理交易验证和 App Store 通知；通知幂等处理。[S16]
4. 向客户端发行独立授权凭据；用户不必为此创建额外密码账号。
5. 系统使用 `pirAuthenticationToken` 向 issuer 申请匿名 Privacy Pass。
6. PIR 查询只验证匿名 token，保留隐私机制。[S24]

具体收费类型在成本验证后选一个首发 SKU：买断对应 non-consumable；若必须依靠持续收费覆盖后端，则采用清晰的订阅方案。业务 API 不因价格未定而依赖前端布尔值授权。

恢复购买与多设备使用采用交易归属的合适机制；安装标识不得成为“每台永久购买一次”的误计费依据。退款和权益变化停止继续发新授权，同时根据客户端状态处理 UI。

Apple 当前文档说明 iOS 27 的匿名 token 可有效一周，验签公钥需覆盖已发 token 的有效期。因此不能承诺退款后所有已签匿名请求资格立即失效；密钥轮换也不能使合法存量用户突然无法查询。[S24]

### 8.3 自定义控制面接口草案

这些是拟实现的业务接口，不替代 Apple PIR/Privacy Pass 的协议端点。

| 接口 | 请求要点 | 响应与约束 |
| --- | --- | --- |
| `POST /v1/entitlements/exchange` | 签名交易、环境、必要的安装随机标识 | 校验后返回用户授权；不可接受客户端自行声明 paid=true |
| `POST /v1/entitlements/refresh` | 当前凭据、必要的交易更新 | 刷新资格；速率限制与撤销状态 |
| `POST /v1/app-store/notifications` | Apple 签名通知 | 服务端验签、幂等处理、状态更新 |
| `POST /v1/feedback` | 问题类别、App 自报版本、规则版本、可选截图 | 显式提交；最小保存与删除策略 |
| `GET /channels/stable.json` | 匿名静态读取 | 发现当前发布；最终信任由签名与序号决定 |

StoreKit 交易标识是敏感业务数据；限制访问、记录用途和保留期。PIR/CDN/issuer 的汇总负载指标不应被拼接成个人浏览画像。

## 9 仓库组织与工程约束

```text
apps/ios/
  App/
  FilterExtension/
  Shared/
services/
  control-api/
  pir/
  issuer/
  gateway/
packages/
  rule-schema/
  rule-compiler/
  release-manifest/
rules/
  sources/
  authored/
  imports/
  fixtures/
  catalog/
tools/
  build-apple-artifacts/
  sign-release/
  publish-release/
tests/
  normalization/
  release-compatibility/
  device-scenarios/
  load/
docs/
  architecture.md
  source-licenses.md
  release-runbook.md
  incident-runbook.md
```

- 本次实现只使用 iOS 26 基础 API，不引入 Phosphor 的 iOS 27 解析配置；CI 采用 macOS 26 与 Xcode 26 系列工具链，部署目标为 iOS 26.0。每次构建记录实际 Xcode 与 SDK 版本。
- 若选择只提取 Apple 26 基础示例，可另行核验较低工具链，不从过时 README 推断整个 Phosphor 当前提交可用 Xcode 26 编译。
- App、Extension、App Group、签名团队和 PIR use case 标识统一登记，测试与生产分开。
- 域名、SKU、团队 ID 和仓库名称目前均未指定；模板使用不可部署的示例值。
- 首期运维通过仓库、CI 和小型管理命令完成，不先建设规则 CMS。
- 源码、规则数据和第三方声明分别登记；所有来源下载、格式解析、签名发布有大小和超时边界。
- 不在 PR 或未批准上游输入中执行签名密钥可访问的任意脚本。

## 10 验证计划与验收门槛

### 10.1 引擎与更新正确性

| 测试组 | 关键情形 | 验收依据 |
| --- | --- | --- |
| URL 语义 | 子域、父路径、尾斜线、查询参数、大小写、Punycode、端口、编码 | 固定用例与 iOS 26/27 真机结果一致 |
| 初次启用 | 有效 Bloom、无授权、无网络、错误 token | 显示真实状态，不误报保护已开启 |
| 更新 | 新增拒绝、撤销拒绝、不同参数、新旧 Bloom/PIR 混用 | 可复现的状态与结果，明确生效窗口 |
| 完整性 | 签名错误、哈希不符、截断、超大包、未知 key、旧 sequence | 拒绝污染已知可用版本 |
| 多进程 | 更新时扩展读取、进程中断、磁盘不足 | 不混读不同版本 metadata/data |
| 恢复 | PIR/issuer/gateway 重启、断网重连、长期不打开 App | 恢复路径可用，正常联网优先 |
| 用户意愿 | 更新期间点击暂停、撤销授权 | 不被后台任务重新启用 |
| 共存 | Karing 开关、Wi-Fi/蜂窝、常用网络环境 | 记录实际系统版本与 Karing 配置，不泛化保证 |

JSON Schema 验证只能证明契约结构；发布验收还必须验证签名、许可状态、来源哈希、语义样本、实际服务状态与真机行为。

### 10.2 真实广告效果

选择 5 个实际有开屏广告的高频 App。记录 App 版本、iOS 版本、账号条件、网络、广告缓存状态和启动方式。先确认关闭过滤的对照确实出现广告，再交替测试关闭/开启过滤和现有基础方案。

每个有代表性的条件可先做 10～20 次探索性重复，报告次数与出现率，不从小样本外推出通用成功率。缓存广告、混合内容响应和自定义网络栈导致的失败分别记录。

同时测试登录、搜索、阅读/播放、分享、通知、支付前流程等关键业务；不做未经授权的真实支付。把整个 App 挡住、长时间空白或延迟加载都不能记为去广告成功。

建议的继续投入门槛：5 个候选中至少 3 个相比基础免费方案出现稳定、可见的改善，关键正常流程通过，且维护/运行成本可承受。该门槛是项目内部决策目标，不是现有测试结果。

### 10.3 发布前硬性闸门

1. 规则来源和许可已处理，可追溯到固定输入。
2. 更新一致性、缓存、撤销误拦通过设备验收。
3. 前台与后台能力有准确文案；不能把仅前台应用更新宣传成全自动。
4. PIR、issuer、gateway 可从干净环境重建，密钥持久化与重启恢复通过。
5. 完成 Apple 中继配置验证及所需分发能力。
6. 付费启用前完成服务端权益验证与恢复购买。
7. 对目标商店的审核、隐私和所需资料完成核验。

Apple 对 Packet Tunnel 用途与 VPN 服务另有约束；本方案选择系统 URL Filter，不以隐藏代理功能绕过这些要求。[S25][S26]

## 11 开发任务与排期

以下是初始工程估算，需按工具链、现有代码可编译性和设备可用性调整；Apple 外部审批等待不计入人日。

| 阶段 | 任务 | 产物与退出条件 | 估算 |
| --- | --- | --- | --- |
| P0 平台闭环 | Apple 示例、受控 URL 集、开发签名、PIR 本地服务、两次数据更新 | 真机完成允许/拒绝、新增/撤销、缓存与参数更新；列明阻断项 | 3～5 个开发日 |
| P0 效果验证 | 5 个候选 App、基础方案对照、Karing 与网络切换 | 效果表、正常业务回归、首批规则可用性 | 与前项合计约 1～2 周 |
| P1 规则发布 | schema、来源锁定、同源编译、签名、CDN、版本存储 | 可复现候选构建与受控发布；拒绝无证据规则 | 5～8 个开发日 |
| P1 客户端产品化 | SwiftUI、启用引导、全局暂停、支持目录、诊断、真实更新 | 用户无须编辑配置；后台能力经过实测 | 5～8 个开发日 |
| P1 服务生产化 | 持久化、资源边界、监控、HTTP/2 gateway、issuer、接入验证 | 可重建、可恢复的测试分发环境 | 5～8 个开发日 |
| P2 收费与试用 | StoreKit、服务端权益、退款恢复、10～20 人试用 | 真实购买与恢复流程；成本和付费意愿数据 | 3～5 个开发日 |

单人串行实现，不宜把所有模块的人日当作完全并行。P0 后若更新一致性或目标广告效果不成立，应先修改路线，避免继续堆 UI 和计费功能。

### 11.1 可直接建立的任务

| ID | 优先级 | 任务 | 完成标准 |
| --- | --- | --- | --- |
| P0-01 | 最高 | 建立上游版本与许可记录 | 固定提交、依赖、许可与样例包哈希可追溯 |
| P0-02 | 最高 | 运行最小系统过滤闭环 | 真机对受控允许/拒绝 URL 取得可复核结果 |
| P0-03 | 最高 | 验证版本切换和撤回 | 覆盖缓存、参数、新旧混用与离线恢复 |
| P0-04 | 最高 | 目标 App 与 Karing 验证 | 有对照、有失败记录、有正常流程回归 |
| R-01 | 高 | 实现受限规则输入和编译 | 不支持语义硬失败；来源和证据门槛生效 |
| R-02 | 高 | 同源工件与签名发布 | 一次输入同时产出 Bloom/PIR；哈希与签名可验证 |
| I-01 | 高 | 客户端状态与启停协调 | 保留用户暂停意愿，准确显示系统状态 |
| I-02 | 高 | 可信远程更新与存储 | 中断或损坏不污染已知可用版本 |
| S-01 | 高 | PIR/issuer/gateway 可复现部署 | 干净环境部署、重启与密钥恢复通过 |
| S-02 | 高 | Apple 分发接入 | 固定主机、DNS TXT、测试键、验证凭据和接入记录 |
| C-01 | 中 | 支持目录与主动反馈 | 无伪统计、无默认浏览历史采集 |
| B-01 | 付费前 | StoreKit 与服务端权益 | 购买恢复、退款状态和匿名查询分层正确 |
| Q-01 | 发布前 | 完整回归与运营演练 | 误拦撤回和用户暂停可操作，限制文案准确 |

## 12 长期维护与成本

### 12.1 维护节奏

先设内部目标，不对外承诺全天候客服：每日检查上游变化，有变化才构建候选；普通问题一个工作日内分类；严重误拦优先恢复正常功能；首批支持 App 每 1～2 周及重要版本更新后复测。

规则支持目录保留最后验证时间；超过约定复测窗口标记待验证。每次发布记录新增、删除、适用变化、正常用例回归与已知限制。长期维护投入主要在这里。

### 12.2 可观测性与隐私

客户端可在本地展示系统状态、规则版本、最后成功更新时间和错误码。用户主动反馈时，可选择提交这些诊断、手动填写目标 App/版本及经检查的截图。

服务端监控汇总延迟、错误率、CPU、内存、带宽、令牌发行和数据版本服务状态。不默认保存完整 URL、Cookie、请求体或浏览历史，不给 PIR 查询附加购买或设备身份。

PIR 请求次数、Bloom 命中次数、域名条数不能直接变成广告去除次数。效果指标来自有对照的真实场景测试。[S07][S09]

### 12.3 成本验证

测量 Release 构建的实际负载，Debug 性能不能用于估算商用容量。[S15]

设 `D` 为日活设备数，`q` 为每活跃设备每天缓存后实际发生的 PIR 请求，`t` 为每请求 CPU 毫秒，`u` 为目标 CPU 利用率：

```text
平均 CPU 核需求 ≈ D × q × t / (86400 × 1000 × u)
月工件流量 ≈ 实际更新设备数 × 每月下载次数 × 工件大小
月查询流量 ≈ 活跃设备天数 × q × 每次协议传输量
月实际成本 = 主机与流量 + 工件存储分发 + 构建签名 + 维护工时 + 支持工时
```

平均负载之外还要测峰值、issuer 令牌补充、旧 PIR 数据保留与重启恢复。固定主机账单和按 CPU 秒计费模型不能重复加总。

现有 VPS 可作为后续独立试验环境候选，不能因有免费额度就推断长期商用零成本。低价买断是否成立，要看这些实测数据；不要在尚未测量时承诺永久无服务器成本或无限期维护。

## 13 开发启动条件与交接指令

开始 P0 前需要可用的 macOS/Xcode 和真机；继续 TestFlight 需要 Apple 开发团队、唯一 Bundle ID、固定 HTTPS 主机及工作中的服务。品牌、域名和仓库名称暂用占位，不影响先在受控环境做平台验证。

给开发 Agent 的任务：

> 以本方案为基线，先完成 P0-01 至 P0-04。使用 Apple URL Filter 和 PIR 官方示例，选择性迁移 Phosphor 已核查组件；保留许可证。先固定单一全局数据集，不实现按 App 独立开关、自定义白名单、远程 JS 或虚构统计。用受控 URL 验证允许/拒绝、新增/撤销、参数刷新、缓存重置和离线恢复，并记录 iOS/Xcode/服务提交版本。把任何未通过的更新一致性问题作为阻断项，不用 UI 状态替代实际过滤证据。通过后再实现规则签名发布和客户端自动维护。生产服务、商店发布和真实收费按相应阶段推进。

随附开发契约包只包含 schemas、示例、URL 用例、文档和任务。示例值不能用于生产，也不构成可安装的 App 或已生成的 Apple Bloom/PIR 工件。

## 14 参考来源

以下为主要一手资料。固定提交链接用于复核本次代码结论；实施时如升级依赖，重新跑相关兼容测试。

- [S01 Apple NEURLFilterManager 与 sub-URL 匹配](https://developer.apple.com/documentation/networkextension/neurlfiltermanager.md)
- [S02 Apple URL filters 与请求覆盖](https://developer.apple.com/documentation/networkextension/url-filters.md)
- [S03 Apple urlParsingConfiguration 的系统版本](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/urlparsingconfiguration.md)
- [S04 Apple prefilterFetchInterval](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/prefilterfetchinterval.md)
- [S05 Apple resetPIRCache](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/resetpircache().md)
- [S06 Apple refreshPIRParameters](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/refreshpirparameters().md)
- [S07 Apple reportEndpoint 的受监管设备限制](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/reportendpoint.md)
- [S08 Apple BloomFilterTool](https://developer.apple.com/documentation/networkextension/using-the-bloom-filter-tool.md)
- [S09 Apple NEURLFilterDataFormat](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/NEURLFilterDataFormat.md)
- [S10 Apple OHTTP Onboarding](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/Onboarding.md)
- [S11 Apple PIR 服务 OS 变化及 upcoming 标记](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/OSChanges.md)
- [S12 Phosphor 固定提交与许可](https://github.com/victorantos/Phosphor/tree/5279b196045f6a584b126a4e94437f5539ec8f33)
- [S13 Apple PIR service example README](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/README.md)
- [S14 Apple PIR service example Apache-2.0 许可](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/LICENSE.txt)
- [S15 Apple Swift Homomorphic Encryption](https://github.com/apple/swift-homomorphic-encryption)
- [S16 Apple App Store Server Library for Node.js](https://github.com/apple/app-store-server-library-node)
- [S17 Phosphor PIR 数据构建脚本](https://github.com/victorantos/Phosphor/blob/5279b196045f6a584b126a4e94437f5539ec8f33/Tools/build-pir-database.py)
- [S18 Phosphor 本地规则集合与允许条目处理](https://github.com/victorantos/Phosphor/blob/5279b196045f6a584b126a4e94437f5539ec8f33/PhosphorShared/Sources/PhosphorShared/FilterListStore.swift)
- [S19 Phosphor 扩展 fetchPrefilter 实现](https://github.com/victorantos/Phosphor/blob/5279b196045f6a584b126a4e94437f5539ec8f33/PhosphorFilterExtension/FilterControlProvider.swift)
- [S20 Phosphor PIRConfiguration](https://github.com/victorantos/Phosphor/blob/5279b196045f6a584b126a4e94437f5539ec8f33/Phosphor/PIRConfiguration.swift)
- [S21 Phosphor TODO 与未公开本地部署流程](https://github.com/victorantos/Phosphor/blob/5279b196045f6a584b126a4e94437f5539ec8f33/TODO.md)
- [S22 Apple shouldFailClosed](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/shouldfailclosed.md)
- [S23 Apple fetchPrefilter 约定与格式](https://developer.apple.com/documentation/networkextension/neurlfiltercontrolprovider/fetchprefilter(existingprefiltertag:).md)
- [S24 Apple Anonymous Authentication](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/Authentication.md)
- [S25 Apple TN3120 Packet Tunnel 用途](https://developer.apple.com/documentation/technotes/tn3120-expected-use-cases-for-network-extension-packet-tunnel-providers.md)
- [S26 Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
