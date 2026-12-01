# Stilluno 后端：可运行边界与开发步骤

这次提交提供两个独立开发部件：**Node 控制服务**和**Apple 官方 Swift PIR 的固定版本运行流程**。规则构建结果由前者按字节分发，后者处理同一份 `pir-input.txtpb`。控制服务已经实现 Apple 签名验证、交易实时回查、通知幂等、撤销及本地权益状态；Apple sample 的 Privacy Pass issuer 仍使用开发 allowlist，生产每用户授权接线尚未完成。

本文不将本地脚手架描述为已部署服务、已通过 App Review 的付费产品或已验证真机去广告效果。总体产品与隐私设计见 [technical-plan.md](technical-plan.md)，发布格式见 [contracts.md](contracts.md)。

## 1. 当前可以运行什么

| 部件 | 实际实现 | 当前边界 |
|---|---|---|
| 控制服务 | Node 24 原生 TypeScript；`127.0.0.1:8787`；HTTP JSON 接口 | 生产部署需要 HTTPS 反向代理、备份、流量治理 |
| 规则下载 | 已签名工件按原始字节只读分发；路径/Host 白名单；ETag/HEAD | 服务端不持有发布私钥；客户端必须验签、验 hash、校验 sequence |
| 购买兑换 | Apple 官方 SDK 验证设备 JWS，再请求官方 `getTransactionInfo` 并验证返回 JWS | 真实 Apple 配置/证书/API key 不在仓库；缺配置返回 503 |
| 恢复购买 | 客户端提交 StoreKit 当前权益的 JWS，复用同一购买链 | 无账号密码；不是绕过 Apple 的 `paid:true` 开关 |
| 撤销/通知 | 验证 Notifications V2 外层和内层签名；SQLite 原子幂等；按交易 signedDate 防回放 | 未接通知补偿任务；不承诺已发匿名 token 即时撤销 |
| 诊断反馈 | 登录后仅收原因枚举、App build、OS version、release ID、开关状态 | 不收 URL、Cookie、设备 ID、截图、任意备注；暂不能定位具体误杀站点 |
| PIR 开发运行 | 固定 Apple service/processor commit；实际 `PIRProcessDatabase` / `PIRService`；同源输入重验 | 本机无 Swift 的环境只能运行配置和 Node 测试；Swift 运行以实际 CI/开发机结果为准 |
| 生产匿名授权 | 控制端提供 `/internal/issuer/authorize` 权益检查边界 | issuer 尚未调用它；不把控制 token 自动塞入示例 allowlist |

这里采用一个全局规则集，不按购买等级、设备或用户路由 PIR dataset。购买只决定能否新领匿名 token，PIR 查询不接收购买 JWS 或原始交易 ID。

## 2. 先运行控制服务，不需要购买配置

在仓库根目录：

```sh
npm ci
cp services/control/.env.example services/control/.env
npm start --workspace=@stilluno/control
```

另一终端：

```sh
curl --fail http://127.0.0.1:8787/health
```

响应形如：

```json
{"status":"ok","mode":"development","purchases":"disabled","pir":"external_service_required"}
```

`.env` 相对路径从 `services/control` 解析。默认公开工件目录是仓库 `artifacts/public`，SQLite 位于 `services/control/.work/control.sqlite`。这些运行数据不应提交。未配置 Apple 时，兑换与通知接口明确返回 `503 apple_*_not_configured`，其他静态服务可独立开发。

只有需要测试授权接口时，才本机生成两个**不同**的随机值：

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

将第一个写入 `STILLUNO_DEVELOPMENT_TOKEN`，另一个写入 `STILLUNO_ISSUER_SECRET`，保存在未跟踪的 `services/control/.env`。前者只允许开发 bootstrap；后者只用于将来的受信 issuer 对控制端的请求。不要写进 App 的生产配置。

`POST /v1/development/authorize` 接受 bootstrap Bearer 和 JSON `{}`，返回新生成的 `userToken`，有效期 1 小时，响应带 `source:development` / `developmentOnly:true`。这个 token 可测试 refresh、feedback 和 issuer 检查边界，**不能证明购买，也不能直接用于当前官方 sample 的 PIR**。

## 3. HTTP 合约

所有 POST 使用 `Content-Type: application/json`。最大请求体 64 KiB，不支持压缩请求体。未知字段会拒绝，不接受 `paid`、任意 `url` 或其他便利后门。普通错误只返回稳定错误码，不回显输入、Apple 原始异常或本地路径。

| 方法与路径 | 输入/身份 | 结果 |
|---|---|---|
| `GET /health` | 无 | 模式与购买配置状态；不代表外部 PIR/Apple 网络就绪 |
| `GET/HEAD /channels/{channel}.json` | 无；channel 为 development/beta/production | 不可信发现指针；App 以预置 origin 拼装 release 路径 |
| `GET/HEAD /releases/{id}/manifest.payload.json` | 无 | 原始签名 payload |
| `GET/HEAD /releases/{id}/manifest.sig` | 无 | 64 字节 Ed25519 签名 |
| `GET/HEAD /releases/{id}/bloom.plist` | 无 | 预过滤工件 |
| `GET/HEAD /releases/{id}/catalog.json` | 无 | 规则说明工件 |
| `POST /v1/development/authorize` | bootstrap Bearer；`{}`；仅 development | 每次生成独立开发 token |
| `POST /v1/entitlements/exchange` | `{"signedTransactionInfo":"<JWS>"}` | 有效订阅兑换每用户 Bearer，附权益及 token 到期时间 |
| `POST /v1/entitlements/refresh` | 用户 Bearer；`{}` | 本地已验证权益状态；不延长 token，也不冒充 Apple 实时同步 |
| `POST /v1/app-store/notifications` | `{"signedPayload":"<JWS>"}` | Apple 签名验证后 `accepted:true`；重复 UUID 返回 `duplicate:true` |
| `POST /v1/feedback` | 用户 Bearer；下方严格格式 | 202，回执 UUID |
| `POST /internal/issuer/authorize` | 独立 issuer secret Bearer；`{"userToken":"..."}` | 仅 `authorized:true` 与到期时间；不返回交易/用户标识 |

反馈示例：

```json
{
  "reason": "false_positive",
  "appBuild": "1",
  "osVersion": "26.1",
  "releaseId": "dev-001",
  "filterEnabled": true
}
```

原因仅允许 `false_positive`、`ads_visible`、`activation_failed`、`update_failed`。此版本有意只收最小诊断，后续站点反馈应另行设计**明确用户主动提交、域名最小化及预览脱敏**流程，不能悄悄开放全量 URL/截图上传。

发布工件接口只服务列出的文件名，不列目录、不接收上传、不访问任意 path、不把 `pir-input.txtpb` 或构建私钥公开。最大单工件 1 MiB，拒绝路径穿越、百分号编码路径和符号链接。发布目录必须由受信发布任务管理；用新 release ID 发布，避免覆盖已缓存的 immutable 路径。

## 4. 配置真实 Apple 购买验证

实现依赖固定为 Apple 官方 `@apple/app-store-server-library@3.1.0`（MIT）。官方要求提供 Apple root CA，并用 `SignedDataVerifier` 核验签名。Stilluno 永远启用在线证书撤销/有效期检查；不接受会跳过签名的 `Xcode` 或 `LocalTesting` SDK 环境。[官方库与示例](https://github.com/apple/app-store-server-library-node/tree/v3.1.0)

需要配置：

| 配置 | 含义 |
|---|---|
| `APPLE_ENVIRONMENT` | 严格为 `Sandbox` 或 `Production` |
| `APPLE_BUNDLE_ID` | 与实际注册 App 匹配的主 bundle ID |
| `APPLE_PRODUCT_IDS` | 逗号分隔允许的自动续订订阅 product ID |
| `APPLE_ROOT_CA_FILES` | 从 [Apple PKI](https://www.apple.com/certificateauthority/) 获取并审查的 DER root CA 路径 |
| `APPLE_APP_ID` | Production 必填的数字 appAppleId |
| `APPLE_API_KEY_FILE` | App Store Connect In-App Purchase API 私钥路径 |
| `APPLE_API_KEY_ID`、`APPLE_API_ISSUER_ID` | 对应 key ID 和 issuer UUID |

Production 还须 `STILLUNO_MODE=production`，不能配置开发 bootstrap。Sandbox/Production、不同 bundle/product 集合使用**不同数据库**：SQLite 的 namespace 校验会拒绝直接复用旧环境，防止测试 token 和 sandbox 权益混进生产。

购买兑换顺序：

1. 用官方 SDK 验证客户端 JWS 的证书链、签名、bundle 和环境。
2. 检查允许的订阅 product ID、订阅类型、交易 ID、时间字段。
3. 调用 Apple 认证 API `getTransactionInfo` 读取该笔交易的最新信息，避免把历史有效 JWS 当作“仍未退款”的证据。
4. 再次验证 Apple 返回的 JWS，并核对 transaction ID/original transaction ID 与时间顺序。
5. 持久化交易状态；过期、已撤销、已升级的旧交易不能兑换新 token。
6. 生成 32 字节随机 Bearer，数据库只存 SHA-256；token 最长 7 天且不超过当前订阅有效期。

恢复购买需要客户端从 StoreKit 当前权益中提供仍有效的交易。后端不从任意旧交易自动遍历所有续费历史；客户端拿到新续费交易后重新 exchange。每条原始购买链最多保留 10 个当前控制 token。`refresh` 只是检查已有 token 和本地权益，续期需重新 exchange，不能靠反复 refresh 无限延长。

通知先验证外层 JWS，再独立验证 `signedTransactionInfo`。事务内插入唯一 notification UUID 并更新交易，重复通知不会重复处理。每笔交易的退款是 sticky 状态，旧签名甚至稍后无撤销字段的同笔交易都不能恢复它；新的续费交易使用新的 transaction ID。现阶段不自动处理退款撤回、billing grace、订阅迁移和 Advanced Commerce；需要明确实现后再扩大商业承诺。

数据库保存交易 ID、原始交易链、product ID、到期/签署/撤销时间，以及哈希 token；不保存完整 JWS、证书/私钥、请求体、IP 或浏览记录。SQLite 文件 0600，目录按 0700 创建，启用 WAL 和 busy timeout。这里只交付单节点存储，正式上线前需要备份恢复、状态迁移、过期数据治理、漏通知补偿与监控。

## 5. 运行真实 Apple PIR 开发服务

直接用 [infra/pir/README.md](../infra/pir/README.md) 的步骤。代码固定：

- `apple/pir-service-example@00d107f46d587a889f0d5555034c02b8a71e2bdb`。
- `apple/swift-homomorphic-encryption@a791290fea39e0e3e5bf461ac2caeeda660d4916`，与上项 `Package.resolved` 的 HE revision 完全一致。

两者保持各自提交的 `Package.resolved`，构建使用 `--force-resolved-versions` 并在结束后检查锁文件/源码未变化。运行调用官方 `PIRProcessDatabase` 和 `PIRService`，没有 Node 明文查询替代实现。Apple 对该仓库的定位和最低平台要求见 [官方 README](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/README.md)。

本地流程最多支持 50,000 条、1 个 shard，采用官方示例的 `n_4096_logq_27_28_28_logt_5`，`databaseType:keyword`。它是起步参数，不是成本、内存、吞吐或海量广告库性能保证。`prepare` 重新构建验证来源快照和所有输出，再原样复制 `pir-input.txtpb`。value 为 ASCII 字节 `"1"`，key 去掉 scheme；不悄悄增删规则。[官方输入与测试配置](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/TestingInstructionsNEURLFilter.md)

服务提供真实 `/config`、`/key`、`/queries` Protobuf 协议与 Privacy Pass 的 issuer 目录、`/token-key-for-user-token`、`/issue`。`GET /config` 不带身份，其他 PIR 请求使用 Privacy Pass；用户 Bearer 只用于 issuer。Node 控制服务完全不实现这些 PIR 路由。[官方 HTTP 协议](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/HTTPEndpoints.md)

默认 bundle ID 是 `com.stilluno.app`，usecase 必须为 `com.stilluno.app.url.filtering`；改 bundle 时同时改 iOS 未跟踪的 `Local.xcconfig` 与 PIR `.env`。生成的 token 只用于明确 Debug 的本地开发。

真机连接 Mac 时，`127.0.0.1` 指 iPhone 自己。**当前 Stilluno App 即使 Debug 也严格要求固定 HTTPS origin，并拒绝 `.local` 与自定义端口**。因此用当前 App 联调时，需要将自己的固定 HTTPS 域名通过具有设备信任证书的反向代理连接到这些本地服务，填写域名 origin；控制端 `STILLUNO_ALLOWED_HOSTS` 同步添加该域名。服务可以保持回环监听。

Apple 官方 sample 另有较宽松的 Xcode 开发流程，允许 HTTP、Mac `.local` 名称及自定义端口；如独立运行官方 sample 进行协议排查，可显式设置 `PIR_ALLOW_NETWORK=1` 与 `PIR_HOST=0.0.0.0` 供受信 LAN 访问。**这不是当前 Stilluno 配置可以直接照填的方式**。TestFlight/App Store 仍需固定 HTTPS origins 和 Apple OHTTP relay onboarding。[官方 onboarding](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/Onboarding.md)

## 6. 生产 issuer 还要完成的实质工作

Apple sample 的 `PrivacyPassState` 目前在进程内创建 issuer 私钥和 nonce store，用户授权来自配置文件中的 token 集合；这个实现不会调用 Stilluno 控制端。[固定版本源码](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/Controllers/PrivacyPassState.swift)

生产接线应由 issuer 在 `/issue`（以及兼容旧系统的 `/token-key-for-user-token`）执行每用户 Bearer 检查，经私网/mTLS 调用 `/internal/issuer/authorize`，有效后才签 Blind RSA request。该请求只需验证是否有权益，不把交易 ID 或用户身份加入匿名 token、PIR query 或共享访问日志。

随后补齐持久化密钥/nonce、轮换、重放防护容量限制、多实例一致性、issuer 公钥保留、OHTTP gateway、Apple relay 注册与失败降级。Apple 目前说明 token 可有效一周，旧公钥需要在最后签发后保留足够时间；失去订阅后拒绝新签发，不承诺此前匿名 token 瞬间失效。[官方认证说明](https://github.com/apple/pir-service-example/blob/00d107f46d587a889f0d5555034c02b8a71e2bdb/Sources/PIRService/PIRService.docc/Authentication.md)

## 7. 验证记录与 CI 入口

```sh
npm run check --workspace=@stilluno/control
npm test --workspace=@stilluno/control
node --check infra/pir/cli.mjs
node --test infra/pir/test.mjs
```

控制端测试实际启动回环 HTTP 服务器，覆盖未配置拒绝、错误 Host、目录穿越、符号链接泄露、无授权请求、反馈敏感字段拒绝、生产关闭开发入口、真实 Apple SDK 拒绝伪造 JWS、通知重放、退款后旧签名回放、数据库重启持久化和环境隔离。成功支付的业务流通过注入测试 verifier 验证状态机；**测试注入只存在代码参数，环境变量不能启用假 verifier**。未使用真实 Apple 交易来冒充支付验收。

PIR Node 测试覆盖真实 Apple 配置生成、默认私有监听、强 token、与规则编译输入逐字节一致和篡改拒绝。需要 Swift 的 CI job 可在支持所锁 Swift 依赖的 macOS runner 执行：

```sh
node infra/pir/cli.mjs init
node infra/pir/cli.mjs fetch
node infra/pir/cli.mjs build
node packages/rules/src/cli.ts build --rules examples/demo-rule.json --out artifacts/pir-ci-build --channel development
node infra/pir/cli.mjs prepare artifacts/pir-ci-build
node infra/pir/cli.mjs smoke --start
```

`smoke --start` 会检查真实 Protobuf config、issuer 目录大小/结构、合法 Bearer 获取公钥、无身份 issuer/query 拒绝，并自动停进程。这仍不等于客户端成功执行加密查询；完整验收需真机覆盖 block/allow、系统缓存、Bloom/PIR 更换、睡眠后台、弱网、退款与恢复购买等情形。

正式上线前最核心的剩余项是：真实真机阻断证据、实际 Sandbox 购买/续费/退款链路、生产 issuer 接线、OHTTP onboarding、经授权与回归验证的规则数据。当前代码使这些步骤有可运行的基础与明确接口；没有将它们写成已完成。
