# Stilluno 规则构建与签名发布

`packages/rules` 已实现 Node 24 原生 TypeScript CLI。它把人工审阅的规则记录转换成同一份规范化 key 集合，再生成 Bloom、PIR 输入和可验签发布包。开发示例仅验证工程闭环，仍是 `exampleOnly: true`、授权与效果证据 `pending`；`.invalid` 地址不能用于真实广告过滤。

## 1. 本地快速验证

从仓库根目录运行，Node 版本至少 24。先用根目录锁文件安装依赖：

```sh
npm ci
npm run check -w @stilluno/rules
npm run test -w @stilluno/rules
node packages/rules/src/cli.ts --help
```

各命令 stdout 输出单行 JSON；错误输出到 stderr，退出码为 1。路径相对当前工作目录。以下目录需尚不存在，避免覆盖构建、私钥或不可变发布：

```sh
node packages/rules/src/cli.ts validate \
  --rules examples/demo-rule.json \
  --channel development

node packages/rules/src/cli.ts build \
  --rules examples/demo-rule.json \
  --channel development \
  --seed 0 \
  --out .work/demo-build

node packages/rules/src/cli.ts keygen \
  --out .work/demo-keys

node packages/rules/src/cli.ts release \
  --build .work/demo-build \
  --out .work/demo-published \
  --channel development \
  --release-id demo-001 \
  --sequence 1 \
  --artifact-origin https://rules.example.invalid \
  --pir-origin https://pir.example.invalid \
  --issuer-origin https://issuer.example.invalid \
  --signing-key-id local-development \
  --private-key .work/demo-keys/private-key.pem \
  --compiler-revision 0000000000000000000000000000000000000000 \
  --pir-deployment-ref demo-local \
  --min-client-build 1

node packages/rules/src/cli.ts verify \
  --release .work/demo-published/releases/demo-001 \
  --public-key .work/demo-keys/public-key.raw \
  --signing-key-id local-development \
  --channel development \
  --artifact-origin https://rules.example.invalid \
  --pir-origin https://pir.example.invalid \
  --issuer-origin https://issuer.example.invalid \
  --client-build 1 \
  --minimum-sequence 0
```

上面的全零 compiler revision 只在开发示例允许。真实构建使用已审阅编译器的 40 位 Git commit。`.work/demo-keys/private-key.pem` 只用于本地演示；生成时权限为 `0600`。正式签名密钥由运维独立管理，不能提交到仓库，也不能分发给 App。CLI 不上传、部署或请求任何网络主机。

重复执行演示请使用新输出目录。发布不可覆盖同一个 `releaseId`；同一通道的下一次发布必须增加 `sequence`。恢复旧规则内容也创建更高序号的新发布。

`validate` 只检查结构、规则语法、状态和明显全局冲突，返回 `evidenceFilesChecked: false` 与 `fixturesExecuted: false`。`build` 才检查要求的本地证据和来源字节；这仍不等于人工审阅或真机测试。

## 2. 构建产物

| 文件 | 内容与用途 |
| --- | --- |
| `dataset.json` | 按契约编码的最终规范化 key 集合；其原始字节 SHA-256 为 `datasetHash` |
| `urls.txt` | 与集合完全相同、逐行一个、不含 scheme 的 key；可交给 Apple 官方 BloomFilterTool 对照 |
| `pir-input.txtpb` | 同一集合生成的 protobuf text；每行 `rows { keyword: "…" value: "1" }` |
| `bloom.plist` | TypeScript 实现生成的 Apple sample 兼容 XML plist |
| `source-snapshot.json` | 原始规则文件、上游来源元数据和本地证据的摘要清单 |
| `inputs/<sha256>.json` | 原始规则输入字节，保留空格、换行和字段顺序 |
| `evidence/…` | 提供证据目录时复制的证据与原始来源内容 |
| `build.json` | 通道、集合摘要、来源清单摘要、数量、Bloom 参数及实现标识 |

规则输入可为单个 JSON 文件，或包含顶层 JSON 文件的目录；不递归导入。最多 10,000 个文件，每个不超过 1 MiB；单条最多 1,000 个 key。Bloom 序列化后不得超过 1 MiB。上述都是本产品的资源边界。

集合编码严格为 UTF-8，无 BOM、紧凑 JSON、字段依次为 `engineProfile` 和 `keys`，末尾一个 LF。ASCII key 先规范化主机大小写，再去重并按 ASCII 顺序排列，路径和 query 保持大小写。相同集合产生相同摘要；示例集合的摘要为：

```text
bc91e06deea56b41db6b1d1716bbec1c81a16c3b03a1d1c81fc851aa91988080
```

`sourceSnapshotHash` 则覆盖完整清单原始字节，清单中的每个输入和证据另有摘要。改变源文件空白可能改变来源摘要，但不改变等价集合的 `datasetHash`。

签发程序不直接信任 `build.json`。它重新解析原始规则、检查当前通道门槛、核对证据和来源、重建集合/Bloom/PIR/清单，再逐字节比较全部构建输出。不能靠把开发构建的标志改成 production 来晋级。

## 3. 保守规则边界

Schema 使用 AJV 2020-12 并启用 URI/date-time 格式校验。规则只能是 `scope: global`、`action: deny`、`semantics: apple_suburl`，不接受额外字段。

编译器额外拒绝 scheme、通配符、正则修饰语、凭据、端口、IP、非 ASCII key、片段、尾随点主机、百分号编码 key，以及 `.`、`..`、重复斜线等不确定路径。国际化主机需先显式写成 Punycode；只规范化 ASCII 主机的大小写，不自动改写路径。

Public Suffix List 检查包含私有后缀，避免把 `com`、`co.uk`、`github.io`、`s3.amazonaws.com` 等公共边界当作规则。未知后缀默认拒绝；`.invalid` 只为开发示例例外。裸注册域名或其根路径拒绝，单独子域主机仍需要完整审核。不能把通过这些静态检查理解为已证明主机为广告专用。

所有 `mustAllow` 在全局集合上检查明显的同主机/祖先域/路径冲突。检查结果只能发现部分冲突，不模拟 Apple 的子 URL 派生。`mustDeny` 与 `mustAllow` 都需要继续在真实系统执行；编译器始终标记 `fixtureStatus: not_executed_by_compiler`，不自动填写真机通过。

Apple 默认子 URL 生成包含主机和路径/query 的相关变体，不能宣称这里是精确完整 URL 匹配。`testedAppRefs` 只是测试目录引用，不限制运行时应用范围。Bloom 命中也只是需要进一步 PIR 查询的可能命中。[Apple 官方 Bloom 工具说明](https://developer.apple.com/documentation/networkextension/using-the-bloom-filter-tool)

## 4. 正式通道的本地审阅输入

beta 与 production 一致要求：非示例、`verified`、授权 `approved`、效果证据 `passed`，所有 Schema 要求的审阅者/时间/报告/系统版本字段齐全。已拒绝授权、效果失败和退休规则不能进入任何构建。`.invalid`、`.test`、`.example`、`.localhost`、`.local`、`.internal`、`home.arpa`、`example.com/net/org` 及其子域、全零来源摘要和示例规则不得用于正式发布。服务 origins 同样执行这些限制，即使它们被传为“可信配置”。

另外必须提供 `--evidence-root DIR`。每条规则引用的 `authorization.evidenceRef` 和 `evidence.reportRef` 是这个目录内的相对文件路径，原始上游快照位于 `sources/<contentSha256>`。例如：

```text
review-materials/
  authorization/rule-001.txt
  reports/rule-001.json
  sources/<64位原始来源SHA256>
```

引用不能包含绝对路径、URL、百分号编码、反斜线、空路径段、`.` 或 `..`。证据读取拒绝符号链接；每个文件限 10 MiB。来源内容的真实 SHA-256 必须与 provenance 一致；证据文件本身也保存字节大小和摘要，以便复审和复现。

**本地文件存在和摘要一致并不能证明许可有效，也不能证明报告如实记录了真机结果。** 工具尚未实现可信测试执行器、报告签名和完整上游许可证审核。审核者必须实际复查许可证链、适用条件、功能回归与广告效果。单元测试中的“正式形状”记录只在临时目录构造，用于验证门槛，未作为规则或证据提交。

## 5. Apple Bloom 实现依据

本工具的算法与 plist 字段直接对照 Apple 官方 `FilteringTrafficByURL` sample，保留许可在 `packages/rules/licenses/Apple-Sample-Code.txt`。它是独立 TypeScript 实现，没有在本环境调用 Apple macOS CLI。

- 官方说明：[Using the Bloom filter tool](https://developer.apple.com/documentation/networkextension/using-the-bloom-filter-tool)
- 官方压缩包：[FilteringTrafficByURL.zip](https://docs-assets.developer.apple.com/published/ab6517c07cf8/FilteringTrafficByURL.zip)
- 本次审阅的压缩包 SHA-256：`f77eb013b334790a6e42c44f529170119588d2c90f9cc97a7b44d6519cd310d2`
- 参考文件：`SwiftBloomFilter/SwiftBloomFilter/BloomFilter.swift`、`FNV1aHash.swift`、`Murmur3Hash.swift`、`SwiftBloomFilterTests/SwiftBloomFilterTests.swift`、`BloomFilterTool/BloomFilterTool/BloomFilterTool.swift`。

算法为 32 位 FNV-1a 和 MurmurHash3 x86-32 双重哈希，UInt32 回绕后对 bitCount 取模，字节内最低位先置位。bitCount 与 hashCount 都按官方公式向上取整，容忍度固定 `0.001`；默认种子 `0` 用于可复现构建，也可指定 UInt32 `--seed`。seed 不是加密密钥。Apple 文档说明了相同哈希要求。[fetchPrefilter 官方文档](https://developer.apple.com/documentation/networkextension/neurlfiltercontrolprovider/fetchprefilter(existingprefiltertag:))

生成全部 7 个 Apple Codable 字段：

| plist key | plist 类型 | 含义 |
| --- | --- | --- |
| `data` | data/base64 | 小写字段名，实际 Bloom 字节 |
| `bitCount` | integer | 有效 bit 数 |
| `byteCount` | integer | `ceil(bitCount/8)`，与 data 长度一致 |
| `hashCount` | integer | 每个输入的哈希次数 |
| `murmurSeed` | integer | UInt32 种子 |
| `itemCount` | integer | 唯一 key 数量 |
| `falsePositiveTolerance` | real | `0.001` |

官方 golden 输入是 `example.com`、`example2.com` 至 `example9.com`、`example10.com/resource?query=bugs`，seed 为 `1267652889`；预期 bitCount `144`、byteCount `18`、hashCount `10`，data 的 base64 为 `JGguOvZzlBEHYkUWJC5vw/eH`。自动测试直接比较这些官方预期字节，同时覆盖官方 FNV/Murmur vectors。因此测试验证的是实现与已固定参考数据一致，不是设备已经启用过滤。

XML 的空白和字段顺序无需与 Swift PropertyListEncoder 完全相同。签名发布中使用**完整原始 plist 文件的 SHA-256 作为 Bloom tag**，不使用单独 `data` 的摘要、releaseId 或 datasetHash。PIR 文本 value 遵循官方 sample 的 ASCII 字节字符串 `"1"`，不是单个二进制 `0x01`。

官方连通性测试 key（例如 `www.apple.com/url-filter-test`）不会被偷偷插入集合。需要时先建立显式规则/来源记录，再让同一个构建把它纳入 Bloom 与 PIR；demo 不具备设备激活条件。

## 6. 发布和验签契约

发布输出 `releases/<releaseId>/`，包含：

- `manifest.payload.json`：符合根 release schema 的 UTF-8 原始字节。
- `manifest.sig`：对上述字节签名的 64 字节原始 Ed25519 签名。
- `bloom.plist`：原始字节摘要和长度均在 manifest 内。
- `catalog.json`：`{"schemaVersion":1,"releaseId":"…","entries":[]}`。

目前没有可信应用目录导入流程，catalog 保持空数组。不能从 demo、`testedAppRefs` 或“可能支持”推导成已经验证的 App 条目。需要正式目录时，先实现独立审阅和证据合同，再扩展生产者与消费者。

私钥采用 PKCS#8 PEM；公钥同时输出 SPKI PEM、32 字节 raw 和其 base64 文本。CryptoKit 的 `Curve25519.Signing.PublicKey(rawRepresentation:)` 使用 raw 字节。客户端只允许从内置可信 key ID 集合选择公钥；这里没有远程密钥自动轮换。

验证顺序是限制大小/UTF-8/深度并拒绝重复字段 → 由 key ID 选择预置公钥 → 对原始 payload 验签 → Schema/通道/客户端构建号/递增序号 → 固定 PIR/issuer origins → 工件 exact origin/path → bytes/SHA-256 → plist/catalog 内容检查。manifest 上限 64 KiB，工件各限 1 MiB，签发时间不能超前本地时钟 5 分钟。

工件 URL 必须精确等于配置的 HTTPS origin 加 `/releases/<同一个releaseId>/bloom.plist` 或 `catalog.json`；不接受跳到任意主机、其他发布目录、端口、百分号路径或相对路径。CLI 只验本地文件，不请求远程地址。远程客户端还必须限制重定向、大小及超时。

`channels/<channel>.json` 只是未签名发现指针，含 schemaVersion、channel、releaseId、sequence、manifestUrl、signatureUrl。消费者应只取安全格式的 releaseId，并从内置 CDN origin 拼接固定路径，随后仍完整验签；不能把指针当成可信序号或可信任新主机的依据。

本地发布通过锁目录串行化、拒绝已有发布 ID、检查通道序号和原子替换指针。如果进程被强制终止留下 `.publish-lock`，运维需先确认没有发布进程再移除锁；失败写入的目录不能被当作已发布包。复制到远端对象存储还需配置版本路径不可变。

## 7. 验证范围与下一步

自动测试覆盖官方 Bloom golden、哈希 vectors、严格 JSON、Public Suffix List、全局明显冲突、确定性 digest、demo 正式通道拒绝、来源/证据路径约束、原始字节签名、错误公钥、篡改、序号回退、固定主机、客户端版本和产物大小/摘要。

尚待 Mac/iPhone 与正式服务完成：真实 URL 派生语义、授权审批、PIR 建库和兼容部署、端到端过滤、正常功能回归、耗电以及系统缓存/更新时序。一个签名正确的 release 只说明发布内容通过约定校验；`datasetHash` 和 `pirDeploymentRef` 均不能证明系统正在使用相同 PIR 数据，也不保证 Bloom/PIR 原子切换。
