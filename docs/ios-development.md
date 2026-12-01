# Stilluno iOS 开发与验证

## 当前交付

`apps/ios` 是原生 SwiftUI App、URL Filter Control 扩展、共享验证模块和可生成的 Xcode 工程。目标系统是 **iOS 26.0 及以上**，使用 Swift 6；实现不依赖 iOS 27 的 URL 解析配置或报告接口。

这是开发基线，尚不是可安装即生效的商业发行版。仓库默认服务地址为 `.invalid`，签名公钥为空，开发凭据为占位文本。默认构建会显示“等待开发配置”，无法开启过滤，也不会显示“已保护”。当前真实 App 验证目录为空。

| 范围 | 已实现行为 |
| --- | --- |
| 界面 | 中文／英文界面；一个全局开关；手动暂停；规则准备；验证目录；系统诊断复制 |
| 系统控制 | `NEURLFilterManager` 真实配置、保存、启停、状态与配置通知观察；查询历史断开错误 |
| 首次启用 | 先下载并完整校验工件，保存 App Group 数据，再请求系统启用 |
| 更新 | 前台检查与应用；用户在 App 内暂停可取消更新后的重新启用 |
| 可信数据 | 内置 Ed25519 公钥；原始 Manifest 字节签名；严格字段、重复字段、层级、大小、摘要、时间、通道与递增序号校验 |
| 存储 | 每个版本独立目录；已有版本不可覆盖；原子替换 `active.json`；App 是唯一写入方 |
| 扩展 | 读取并重新校验活动 Manifest 与 Bloom；首次无工件报错；同一 tag 返回 `nil` |
| 本阶段限制 | 仅支持私有开发凭据；无生产用户授权、订阅核验、App Store 发行配置或后台规则下载 |

## 工程结构

```text
apps/ios/
  project.yml                         XcodeGen 工程与 scheme
  Config/Base.xcconfig                不能激活过滤的默认设置
  Config/Local.example.xcconfig       本机配置模板
  Stilluno/                          SwiftUI 与系统状态控制
  Shared/RuntimeConfiguration.swift  App / 扩展共用的固定信任配置
  FilterExtension/                   NEURLFilterControlProvider
  Packages/StillunoCore/              Manifest / 签名 / Bloom / 存储与测试
```

`StillunoCore` 不依赖 NetworkExtension 或界面。它使用 Apple 系统的 Foundation、CryptoKit，可以在 macOS 运行单元测试；当前没有添加 Linux CryptoKit 兼容依赖。生成的 `.xcodeproj`、本机 `Local.xcconfig`、DerivedData 和 Swift 构建缓存已忽略。

## 生成、测试、编译

需要含 iOS 26 SDK 的 Xcode 26；CI 使用标准 `macos-26-intel` runner，并固定 `DEVELOPER_DIR` 为 Xcode 26.6；这避免本轮遇到的 ARM64 托管容量不足。XcodeGen 工程语法要求版本至少 2.44，根 CI 固定实际下载版本并记录工具输出。

在仓库根目录执行：

```bash
swift test --package-path apps/ios/Packages/StillunoCore
cd apps/ios
xcodegen generate
xcodebuild -project Stilluno.xcodeproj -scheme Stilluno \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

模拟器构建仅验证源码与 SDK、链接和打包，不证明 NetworkExtension 权限、URL 过滤、PIR、耗电或真实广告效果。真机运行必须使用自己的有效签名配置。

### Node → Swift 工件互通测试

先运行根目录开发演示命令，由 Node 规则工具实际生成 Ed25519 密钥和签名工件。然后将下面两项环境变量传给 `swift test`：

| 环境变量 | 内容 |
| --- | --- |
| `STILLUNO_TEST_RELEASE_DIR` | 含 `manifest.payload.json`、`manifest.sig`、`bloom.plist`、`catalog.json` 的绝对目录 |
| `STILLUNO_TEST_PUBLIC_KEY_PATH` | Node 导出的 `public-key.raw` 文件，必须为 32 字节 |

根演示生成的 `.work/demo/latest.json` 保存 `releaseDirectory` 与 `publicKeyPath`，根 CI 会读取并导出。测试直接用 CryptoKit 验证 Node 的 64 字节原始签名，再解码 Manifest、核对两个工件的字节数和 SHA-256、解码 Bloom 和目录。若它是 `exampleOnly` 演示，测试还断言 App 的真实激活入口必须拒绝该版本。签名和格式互通不等于该演示可启用。

普通本机测试未设置两项变量时，只跳过这一项集成测试；仅设置一项会失败。单元测试另覆盖原字节变动、重复／转义重复字段、未知字段、错误主机与路径、错误通道、版本门槛、回放、未来时间、未受信任公钥、Bloom 参数与 padding、工件损坏、目录版本不一致、暂存／激活分离和序号不能回退。

## 开发者真机配置

1. 将 `apps/ios/Config/Local.example.xcconfig` 复制为同目录 `Local.xcconfig`。此文件不提交。
2. 填写自己的 Apple Developer Team 与唯一 App Bundle ID。扩展默认是 `${AppBundleID}.filter`，App Group 默认是 `group.${AppBundleID}`。两 target 都必须具有匹配的 App Group 与 Network Extension `url-filter-provider` 权限和 provisioning profile。
3. 配置自有、可达、有效 HTTPS 的 PIR、Privacy Pass issuer 和工件 CDN **固定 origin**。PIR 与 issuer 不允许端口、路径、查询或片段；App 和扩展中的 `NSPIRConfiguration` 与运行时地址共用同一构建设置。
4. 将开发签名公钥的原始 32 字节转为 Base64，填入 `STILLUNO_SIGNING_PUBLIC_KEY_BASE64`，并使 `STILLUNO_SIGNING_KEY_ID` 与 Manifest 一致。私钥只能留在发布端；App 不下载远程公钥。
5. 配置与 `infra/pir/.env` 匹配的私人开发 PIR token，设置 `STILLUNO_ALLOW_DEVELOPMENT_TOKEN = YES`。它必须只用于 `Debug`、`development` 通道。iOS token 与控制服务开发登录 token 是不同用途，不能互换。
6. 生成工程，用 Xcode 选择 Stilluno scheme，签名后在 iOS 26 真机运行。先用自己控制的测试服务和数据执行 URL 语义用例，再记录实测证据。

默认 App ID 为 `com.stilluno.app`，扩展为 `com.stilluno.app.filter`，对应官方示例的 use case 为 `com.stilluno.app.url.filtering`。这些只是开发占位标识，实际服务必须与自己的 App ID 匹配。

`.xcconfig` 把 `//` 作为注释，因此模板通过 `https:$(STILLUNO_SLASH)$(STILLUNO_SLASH)...` 写 URL。不要直接粘贴含 `//` 的值导致构建设置截断。Base64 公钥若含 `/`，也可把每个 `/` 写成 `$(STILLUNO_SLASH)`，构建时会还原；开发 token 使用 `infra/pir/.env` 内脚本生成的随机 base64url 文本，它不含 `/`。

**开发 token 会进入本机 Debug App 的 Info.plist，不能作为秘密保管或付费鉴权方案。Release 构建始终拒绝这条开发鉴权路径。** 商业发行前，需要实现真实用户凭据交付、受控 issuer 适配、订阅权益验证／撤销与恢复购买，并验证它们与 Apple PIR／Privacy Pass 协议兼容。不能把长期共享 token 作为生产订阅凭证。TestFlight／App Store 还涉及 Apple URL Filter 服务登记与 OHTTP 接入，不能从本地调试成功推断发行链路已开通。

## 数据验证与激活顺序

App 只向内置 CDN origin 发送无身份信息、无 Cookie 的 HTTPS GET。它不接受重定向。每个请求都有超时，先检查响应长度，再逐字节施加硬上限；Manifest 为 64 KiB，签名为 64 字节，单个工件为 1 MiB。

1. 从固定 CDN 读取 `/channels/{channel}.json`。这个指针不受信任，只使用经过字符校验的 `releaseId`；指针中的远程 URL 和 sequence 提示不用于授权。
2. 在同一固定 origin 拼出 `/releases/{releaseId}/manifest.payload.json` 和 `manifest.sig`。
3. 限制 JSON 深度并拒绝重复键，包括转义后重复键；按 key ID 选择内置公钥，对原始字节验签。
4. 校验明确字段集合、通道、最低 build、engine profile、非示例标志、固定 PIR／issuer、工件 origin／路径及递增 sequence。`issuedAt` 允许最多比本机时钟领先五分钟。示例、保留域、全零摘要和占位 compiler revision 不进入 App 激活路径。
5. 下载 Manifest 指定的不可变工件并校验 bytes／SHA-256；解析 Bloom 参数和同一 release 的支持目录。
6. 在 App Group 内写入暂存目录，全部成功后移动为不可变版本目录。若版本 ID 已存在，只有完全相同的字节才允许复用。
7. 若过滤正在运行，先请求暂停并观察停止；随后原子替换包含 active 与最高已接受序号的指针。旧版本文件保留。
8. 若用户仍希望开启，保存系统配置，执行 `refreshPIRParameters()` 与 `resetPIRCache()`，再请求启用。状态由系统返回，不因按钮点击或 `isEnabled` 赋值而宣称运行。

首次开启前始终有完整验证过的本地工件。扩展第一次取不到工件会抛错，不用 `nil` 掩盖缺失；仅当系统持有的 Bloom tag 与活动工件的原始 plist SHA-256 相同，才返回 `nil` 表示未变化。扩展只读 Manifest 与 Bloom，不解析无关目录，减少内存占用。

`Bloom` 包含官方样例的七个字段：`data`、`itemCount`、`falsePositiveTolerance`、`murmurSeed`、`bitCount`、`byteCount`、`hashCount`。本地要求 hashCount 为 1–64、seed 为 UInt32、数据长度与 bitCount 一致且尾部 padding 为零。规则工具输出采用这些字段的兼容包装；其与 Apple golden vector 的一致性、Swift 解码一致性和真机过滤效果是三个分别验证的层面。

## 故障与真实边界

- 下载／验证失败发生在切换前时，已有活动数据保持可读。切换阶段失败后，界面显示操作未完成，不自动声称恢复旧 PIR 版本。
- 暂停、状态通知、错误码与系统偏好读取都是真实 API。诊断中的历史断开错误可能来自上一次失败，不应直接当成当前失败。
- 用户在 App 内暂停会取消正在进行的更新／启用任务，串行等待上一项偏好写入结束，再发出停止请求。网络失败不能重新启用用户已暂停的过滤。
- `shouldFailClosed` 设为 `false`，不会把无法判定的请求一律拒绝。这不保证旧的拒绝缓存立即消失；严重误拦应先使用全局暂停。
- 系统的 `prefilterFetchInterval = 21600` 只是预筛选读取间隔。扩展读取本机活动版本，不会联网下载新规则。当前没有定时后台更新、推送秒级回滚或假装已实现的每日自动维护。
- 支持目录描述测试过的 App 版本和场景。它不按目标 App 隔离规则，不扫描已安装 App，也不代表任意网络栈都受保护。
- `releaseId`、`datasetHash`、Bloom tag 只能说明本机工件记录，不能证明设备 PIR 缓存、服务端数据与本地 Bloom 在同一事务中切换。系统刷新 API 的顺序、暂停间隙、离线设备与新旧数据兼容仍需真机验证。
- 原子指针和 sequence 约束保护正常应用生命周期中的版本采用。卸载、清空 App Group 或受侵害设备不属于现有持久化防回放保证；尚未实现服务器锚定或 Keychain 高水位。
- 当前没有 App Store 图标资产、发行归档与商店元数据。模拟器编译成功不是可提交商店的完整性证明。

## 真机验证门槛

至少在最低支持的 iOS 26 和当前 iOS 26 版本上验证：首次授权前无缺失工件；签名与网络错误保持真实状态；首次 prefilter 取数；自有 URL mustDeny／mustAllow；前台更新及缓存刷新；更新中暂停；系统设置外部停用；离线／服务不可达；锁屏、重启后的 App Group 读取；扩展内存；常用网络栈；Karing 共存；真实广告场景与正常功能回归。每项结果记录设备、OS、App build、规则版本和测试证据；没有执行的项目保持 pending。

此文档不把 Linux 静态检查、macOS 单测或模拟器编译标记为真机通过。实际 CI 结果以仓库 Actions 的日志为准。

## 实现依据

- [Apple URL filters](https://developer.apple.com/documentation/networkextension/url-filters)
- [Apple NEURLFilterManager](https://developer.apple.com/documentation/networkextension/neurlfiltermanager)
- [Apple refreshPIRParameters](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/refreshpirparameters()) 与 [resetPIRCache](https://developer.apple.com/documentation/networkextension/neurlfiltermanager/resetpircache())
- [Apple Bloom filter tool](https://developer.apple.com/documentation/networkextension/using-the-bloom-filter-tool)
- [Apple PIR sample：固定快照的系统变化说明](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/OSChanges.md)
- [Phosphor 固定快照](https://github.com/victorantos/Phosphor/tree/5279b196045f6a584b126a4e94437f5539ec8f33)：用于核实 ExtensionKit 工程声明与 API 调用形态；此 App 为独立实现，未 fork 其完整应用或采用其 iOS 27 解析扩展。

上游完整固定版本、许可与 Bloom golden 来源见根目录 [UPSTREAMS.json](../UPSTREAMS.json)、[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) 和 [Apple sample 许可](../packages/rules/licenses/Apple-Sample-Code.txt)。这份工程不会通过删减许可义务来实现商业分发。
