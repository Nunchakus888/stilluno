# Apple PIR 本地开发接线

这里实际调用 Apple 官方 Swift 可执行文件，不重新实现 PIR、Privacy Pass 或明文 URL 查询。固定来源见 [upstream-lock.json](upstream-lock.json)。Apple 将该服务标注为**功能示例，不应直接生产运行**。

先安装 Node 24、Git、macOS 15+ / Linux 上可兼容所锁依赖的 Swift 工具链。上游入口声明 Swift 6.1+，但当前锁定的 Hummingbird、Swift Protobuf 和 Swift Configuration 等依赖要求 Swift 6.2；因此使用 Swift 6.2 或更新版本（CI 会记录实际 Swift 版本），最终以实际构建结果为准。当前脚手架不自动改依赖来迁就旧工具链。

从仓库根目录运行：

```sh
npm ci
node infra/pir/cli.mjs init
node infra/pir/cli.mjs fetch
node infra/pir/cli.mjs build
node packages/rules/src/cli.ts build --rules examples/demo-rule.json --out artifacts/pir-demo-build --channel development
node infra/pir/cli.mjs prepare artifacts/pir-demo-build
node infra/pir/cli.mjs smoke --start
node infra/pir/cli.mjs run
```

`init` 是首次操作：生成本机随机 token 到未跟踪的 `infra/pir/.env`；不会打印或覆盖已有 token。规则 build 要求输出目录不存在；重复运行时使用新目录。`fetch` 固定两个 Git commit，`build` 使用各自提交的 `Package.resolved` 和 `--force-resolved-versions`，发现源代码/锁文件漂移就停止。`prepare` 重新验证完整规则构建，再调用实际 `PIRProcessDatabase`，核对 1 个分片的数据库/参数文件。仅 `configure <build>` 不需要 Swift，可检查真实配置与输入；其结果明确 `processed:false`，不能启动服务。

默认监听 `127.0.0.1:8080`；`smoke --start` 临时启动并在检查后停止。真正运行时，`run` 将日志留在当前终端，Ctrl-C 停止。

当前 Stilluno App 在 Debug 中也只接受固定 HTTPS origin，拒绝 `.local` 和自定义端口。iPhone 联调需要自己的固定 HTTPS 域名及设备信任的 TLS 反向代理，将请求转到本地服务；不能直接填写这里的 `http://127.0.0.1:8080`。Apple 官方 sample 支持更宽松的 Xcode/LAN HTTP 测试，可独立用于协议排查，但这与当前 Stilluno 的配置校验不同。

此 demo 用例只含 `.invalid` 示例，不代表实际广告规则或 Apple onboarding 验收。`www.apple.com/url-filter-test` 必须作为有记录的正式规则加入共同输入，不能在 PIR 端偷偷额外插入，否则 Bloom 与 PIR 数据不一致。

## 协议检查范围

`smoke` 实际检查官方 `/config`、`/.well-known/private-token-issuer-directory`、带 Bearer 的 `/token-key-for-user-token` 以及未授权 `/queries` 的拒绝。它没有伪造 `/health`，也不把这些检查描述成完整加密查询成功。

完整协议包括 `POST /config`、`POST /key`、`POST /queries` 的 Protobuf 消息，以及 `POST /issue` 的 Blind RSA issuance；匿名 PIR 查询使用 Privacy Pass，不能使用购买凭证替代。完整加密 query 及 iPhone 阻断效果仍需官方客户端/真机测试。

## 控制服务和 sample token

这个固定版本的 Apple sample 从 `service-config.json.tokens` 读取本地 allowlist，并在启动时生成 issuer key。控制服务的每用户 `userToken` **不会自动加入**该 sample allowlist。当前 iPhone 开发测试使用 `.env` 生成的 `PIR_DEVELOPMENT_TOKEN`，仅写入未跟踪的 Debug 配置。

`POST /internal/issuer/authorize` 是控制服务提供的真实权益检查边界，生产 issuer 尚需接入它、持久化及轮换 Privacy Pass 密钥，不能以不断生成 shared token 的方式替代。不得把购买 token 发到 `/queries`。生产还需要独立 OHTTP gateway/relay onboarding 和运维治理，详见 [后端开发说明](../../docs/backend-development.md)。

## 验证

```sh
node --test infra/pir/test.mjs
node --check infra/pir/cli.mjs
```

上述 Node 检查不要求 Swift；它们验证本地配置、拒绝默认公开监听、规则输入一致性和篡改拒绝。Swift 构建与运行是否成功，以实际 CI/开发机器日志为准。
