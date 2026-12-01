# iOS 去广告开发契约 v1

状态：开发准备材料；没有实现 App、Bloom 编译器、PIR 服务或签名发布。

本目录仅包含两个 JSON Schema、两个示例、拟执行的 URL 语义用例和本说明。例子都带 exampleOnly: true，使用 example.invalid 及其子域；它们不代表任何真实广告目标、许可证授权、运行结果或可部署服务。

## 1. 首版固定边界

- engineProfile 固定为 apple-ios26-default-v1：表示本项目拟对 iOS 26 默认子 URL 生成行为建立的适配档案，不是 Apple 发布的 profile 名称。
- scope 固定为 global，action 仅 deny，匹配语义固定为 apple_suburl。
- match.keys 是 Apple 规范化后的子 URL 键，必须去除 scheme，例如 ads.example.invalid/splash；不是完整请求 URL。fixtures 中 requestUrl、mustDeny 与 mustAllow 保留完整 https:// 请求地址。集合匹配仍不承诺逐字符 exact URL 语义；其余规范化与候选子 URL 生成行为必须与官方实现一致并经真机确认。
- 不支持 regex、任意通配、响应改写、远程脚本、按 App 运行时隔离、任意用户白名单或多策略路由。
- testedAppRefs 只是人工维护的验证目录引用，不是过滤条件、安装扫描结果或自动发现的 App 版本。
- 首版只有一套正式全局数据；测试环境使用独立完整配置。生产不随机把同一 PIR 查询分发到不同规则集。

## 2. 规则状态与发布门槛

candidate 是待审候选，verified 是具备审阅记录的可发布候选，retired 表示已停止采用。

Schema 要求 verified 同时满足 exampleOnly: false、authorization.status: approved、evidence.status: passed，并附授权审阅、测试报告、OS 版本和时间。所有示例只能保持 candidate、授权 pending、证据 pending。

这些字段是可检查的记录，不是授权或效果本身。发布程序必须进一步核验：

1. 来源快照确实存在、哈希一致，完整上游授权链已确认并满足归属要求。
2. engine profile 的规范化与匹配语义已落实；不支持的输入拒绝编译，不能通过删修饰符扩大匹配范围。
3. mustAllow 与 mustDeny 在目标系统版本执行通过，正常功能及可见广告场景均有证据。
4. 数据集合只包含 exampleOnly: false 且 verified 的规则；candidate 和 retired 均不得进入正式集合。
5. 重复、祖先／子域、共享主机及例外冲突完成全局检查。删除一个 key 不必然解除祖先 key 的拦截。

Schema 只能做有限字符检查，不是 URL parser、规则许可证审核器或语义证明器。它也不能保证 sourceRevision 是不可变 commit，调用方须固定实际快照。

## 3. datasetHash 定义

同一个规范化 key 集合应同时用于生成 Bloom 与 PIR 输入。

Apple 的 URL Data Record 键排除 scheme，例如 https://www.example.com 对应 www.example.com；PIR 记录值为整数 1。字段匹配与规范化须以固定版本的官方数据格式为准。

v1 的摘要输入约定是一个 UTF-8 JSON 文档，字段按 engineProfile、keys 的顺序输出；keys 为最终唯一 ASCII key 按字节升序排序的数组；采用紧凑 JSON 编码、无空格、不转义斜线，最后只追加一个 LF。该文档的 SHA-256 小写十六进制值写入 datasetHash。

需要先完成规范化再排序；摘要不能修复 key 语义错误。编译器必须保存该规范化文档及编译版本，才能复现构建。datasetHash 是本项目构建标识，不是 Apple 运行时提供的数据版本或原子事务证明。

## 4. 发布 Manifest

release-manifest.schema.json 定义的是本项目应用协议，不是 Apple 系统字段。

- sequence：每个发布通道单调递增；修复或恢复旧规则内容必须使用新 sequence，不能简单降低序号。
- releaseId：不可变发布目录标识，工件 URL 中应与该值一致。跨字段一致性需额外检查。
- artifacts.bloom / artifacts.catalog：下载地址、原始字节数和 SHA-256。服务端需保证版本路径不可变；Schema 的路径格式不能证明不可变。每个工件的 v1 上限为 1 MiB，这是本产品的软件约束，不是 Apple 平台限制。
- artifacts.bloom 对应按官方示例格式生成的 bloom.plist，包含预筛选 data 及 bitCount、hashCount、murmurSeed 等参数。以验证后的原始 plist SHA-256 作为系统预筛选 tag；不使用 releaseId 或 datasetHash 代替该 tag。
- compilerRevision：编译器固定 Git commit，v1 要求 40 位十六进制标识。sourceSnapshotHash：完整来源快照清单原始字节的 SHA-256；来源清单必须固定各上游版本和字节摘要。二者共同辅助复现输入与构建。
- minClientBuild：客户端构建号门槛，客户端拒绝不兼容的新发布，继续显示当前已接受状态。
- pirDeploymentRef：运维记录引用；不能当作设备已切到该 PIR 数据版本的证据，也不能用于带用户身份的查询路由。
- pir.serverOrigin / pir.issuerOrigin：固定 HTTPS origin，无端口、路径、查询、片段。Manifest 不能授权切换到任意主机；必须与 App 内置及 Apple 已登记配置一致。两个主机及配置要求还需按 Apple 当前规则核验。
- exampleOnly: true 只能在 development 通道。beta / production 拒绝示例标志、.invalid 主机、全零 compilerRevision 与全零摘要；这只是最低防误用措施，不代表满足全部上线条件。

示例中的所有全零摘要及 compilerRevision、bytes: 1 和 demo-no-signature 都是占位。没有生成对应 Bloom、目录工件或签名文件。即使示例能通过结构校验，也不能下载、启用或部署。

## 5. 独立签名文件

生产发布采用 Ed25519 对 manifest.payload.json 的原始 UTF-8 字节签名，签名保存在同一不可变发布目录下独立的 manifest.sig 文件中；采用 64 字节原始签名格式。

不能解析 JSON 后重新序列化再验签，空格和末尾换行都属于被签名字节。解析器还须拒绝重复字段并限制嵌套深度。signingKeyId 只能从客户端内置可信公钥集合选择公钥，不允许从 Manifest 指定地址下载新公钥。

客户端顺序：限制文件大小 → 从受限解析得到的 key ID 选择内置可信公钥 → 验证原始字节签名 → 校验 Schema/通道/build/sequence → 校验固定服务主机 → 下载工件 → 验证每个工件 bytes 与 SHA-256 → 保存待采用版本。激活和恢复顺序仍须通过系统 API 真机验证。

本目录不提供私钥或假签名。JSON Schema 不验证数字签名、真实哈希、可信时间、sequence 历史或服务器状态。已知公钥的轮换和撤销需要独立维护流程，首版可通过 App 更新交付受信任公钥变更。

## 6. Bloom / PIR 一致性与回滚

一次构建生成同源工件不等于系统能原子切换。服务端应保留旧 PIR 参数所需数据，先验证新旧兼容，再发布客户端工件。旧参数缓存、离线设备、系统更新调度都必须纳入兼容测试。

前台记录的 Bloom tag、releaseId、datasetHash 只能说明客户端掌握或采用的工件记录，不能证明系统 PIR 缓存已刷新或服务端实际使用同一版本。

上线前需验证 refreshPIRParameters、resetPIRCache 与预筛选更新的实际时序。不能使用虚构 PIR URL 版本路径绕开固定主机限制。

撤回定义为停止问题分发、保留兼容数据、签发更高 sequence 的纠正版并提供全局暂停及前台检查更新；不承诺秒级全设备回滚。严重误拦优先引导用户暂停过滤恢复正常使用。

## 7. URL 语义用例

fixtures/url-semantics.json 是待执行用例集合，不是测试结果。desiredVerdict 是产品希望保留的语义，observedVerdict 为 null，verificationStatus 为 pending。

它覆盖主机名大小写、正常同域路径、path 大小写、query、共享父域、百分号编码与全局作用范围。需要在自有可控测试主机及真机上替换 .invalid 域名执行；不得把无法解析的 .invalid 域名当作真实拦截成功。

当系统默认行为与 desiredVerdict 不同，应拒绝或收窄候选规则，并更新证据与支持范围；不能把产品期望写成已验证平台能力。域名请求命中、PIR 查询次数与广告真正消失分别记录。

## 8. 结构验证范围

使用 JSON Schema 2020-12 校验两个 schema 自身和相应示例，并启用 URI/date-time 格式检查。额外应测试 verified 缺少授权证据、示例进入 production、PIR 主机包含路径，以及工件缺失摘要/大小时被拒绝。

不能假定验证器会默认执行 format；某些安装只把它当作注解。实现时应启用相应格式支持，并检查其可用性。本次在 jsonschema 4.26.0 中显式注册日期时间与本契约 HTTP URI 范围的检查器：2 个 Schema 自检通过，5 个 JSON 可解析，2 个落盘示例通过，1 个仅在内存构造的正向门槛样本通过，初始 25 个反向约束样本均被拒绝。随后按正式 Apple 子 URL 键修订示例并补充构建追溯字段和 1 MiB 软件上限，重新验证两个 Schema、两个示例及仅在内存构造的正式通道结构样本，新增 9 项针对性反向检查均被拒绝。该内存样本只验证门槛逻辑，不作为真实授权或测试证据。

本目录没有实现编译器或运行真机，因此不能标记 URL 用例通过。证据存在、许可证有效、工件不可变、签名正确、服务端健康、App Store 审批、Karing 共存、实际广告效果和耗电均在结构验证之外。

## 9. 上游依据

- Apple URL filters: https://developer.apple.com/documentation/networkextension/url-filters
- Apple Bloom tool: https://developer.apple.com/documentation/networkextension/using-the-bloom-filter-tool
- Apple PIR service example: https://github.com/apple/pir-service-example
- Apple URL data format: https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/NEURLFilterDataFormat.md
- Apple URL filter system changes: https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/OSChanges.md

应在真正实现前将使用的上游代码与依赖固定到明确 commit / tag，并重新核实 Apple 接口可用性。官方示例是协议参考，不是已经加固的生产服务。

## 当前实现说明

当前 Node/TypeScript 编译器实现 Apple 示例的 Bloom 算法并用官方 golden 数据验证。产物不是本环境运行官方 CLI 的结果，系统兼容性仍需 iPhone 实测。Bloom plist 的 7 个字段与 Apple 样例一致；数据摘要、签名与字节互通由 Node/Swift 联合测试验证。
