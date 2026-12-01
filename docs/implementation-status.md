# Stilluno 开发状态

方案基线日期：2026-12-01。已验证的代码提交：[`4db4f32`](https://github.com/Nunchakus888/stilluno/commit/4db4f32e7a337b73a7b22395db10806044e1c2b0)。此页区分代码实现、自动验证与真机验证。

**M0 开发基线已完成：规则工具、iOS App/扩展、控制服务和官方 PIR 开发流程均已入库，关键自动检查通过。** 当前仍是开发版本，尚未完成真实广告覆盖、签名安装或商业发行验收。

## 当前实现

| 模块 | 已实现 | 当前边界 |
| --- | --- | --- |
| 规则工具 | 严格输入、来源/证据快照、确定性集合、Apple 格式 Bloom、PIR 输入、签名发布和验签 | 示例为开发用途；编译器不执行 iOS 系统匹配，也不替代真实广告效果验证 |
| iOS | SwiftUI、真实 NEURLFilter 扩展、可信下载、App Group 工件、全局启停、前台更新与诊断 | 真实服务与开发签名需配置；发行版本拒绝内置开发 token；StoreKit UI 尚未接入 |
| 控制面 | 原字节工件服务、开发授权、Apple SDK 验签与交易回查、SQLite 权益/撤销、最小反馈 | Apple 实际交易联调待完成；当前为单节点开发实现 |
| PIR | 固定 Apple 上游源码、Release 构建、实际数据库处理、基础协议 smoke | 参考服务；生产 issuer 权益接入、TLS/relay/容量待完成 |
| 更新机制 | 不可变工件、本地原子指针、重放限制、前台受控切换 | 没有跨设备和 PIR 的原子切换保证；后台远程更新待实现 |
| 覆盖目录 | 客户端能解析签名目录；当前编译器生成空目录 | 没有已验证的真实 App 广告覆盖；目录审核发布流程待补 |

## 验证结果与证据

[最终 CI：46692173354](https://github.com/Nunchakus888/stilluno/actions/runs/46692173354) 对代码提交 `4db4f32` 的结论为 **success**。

| 检查 | 实际结果 |
| --- | --- |
| Node 严格类型检查 | 规则工具、控制服务均通过 |
| Node 自动测试 | 33 项通过：规则 21、控制面 10、PIR 配置 2 |
| 跨模块 demo | 真实校验→构建→签名发布→离线验签→HTTP 下载原字节检查通过 |
| Swift 核心 | 12 项通过，0 失败；Node → CryptoKit 的签名/工件互通测试实际执行，未跳过 |
| iOS App 与扩展 | unsigned iOS Simulator 构建通过，生成 `Stilluno.app` 与 `StillunoFilterExtension.appex` |
| Apple 官方 PIR | 固定版本服务和处理器均完成 Release 构建；1 条示例数据处理为 1 个 shard；实际服务协议 smoke 通过 |
| npm audit | 当前锁定依赖报告 0 项已知漏洞；这不是完整安全审计或未来无漏洞保证 |

[iOS 构建日志](https://github.com/Nunchakus888/stilluno/actions/runs/46692173354/job/142802251178) 使用标准 `macos-26-intel` runner、Xcode 26.6、Apple Swift 6.3.3、iOS Simulator SDK 26.5；部署目标仍为 iOS 26.0。

[PIR 成功日志](https://github.com/Nunchakus888/stilluno/actions/runs/46683297607/job/142770282567) 来自代码基线 `7149709`，平台为 macOS 26.7.2 ARM64 / Apple Swift 6.3.3。该轮实际生成 `url-0.bin` 与 `url-0.params.txtpb`，处理器自带 5 次验证均返回 1 条；服务监听 `127.0.0.1:8080`，issuer 目录、公钥授权及未授权查询拒绝均通过。此后 PIR 实现与固定上游版本未改变；最终 CI 按改动范围跳过未受影响的重复 PIR 构建。Intel PIR 的重复构建未完成，不计为通过。

PIR 实测输入是 1 条 synthetic `.invalid` 规则，不包含 Apple onboarding key。基础协议检查与处理器自测不等于 iPhone 已执行完整加密 HTTP 查询或实现真实去广告。

本地 Linux / Node.js 24.22.3 同样通过 33 项 Node 测试、严格类型检查和 demo。XcodeGen 固定压缩包的完整安装资源与篡改拒绝也已验证。Apple SDK 的传递依赖 `jsrsasign` 有维护弃用提示，当前 audit 未报告已知漏洞。

## 本轮已解决的构建问题

- GitHub ARM64 runner 容量不足导致 iOS job 在编译前取消，CI 改为标准 Intel runner 并固定 Xcode 26.6。
- XcodeGen 安装器最初遗漏 SettingPresets，导致产品输出路径冲突；现完整保留官方 bin/share 布局及许可证。
- Swift 6.3.3 在 UI 的 actor 方法引用转换阶段崩溃；改为显式闭包后，完整 App/扩展构建通过，保留 Swift 6 并发检查。

## 与方案基线的实施区别

- iOS 工程仅使用 iOS 26 基础 API。
- Bloom 使用 Node/TypeScript 对照 Apple 官方示例实现，官方 golden 数据用于回归；没有把它描述为执行 Apple Bloom CLI。
- 当前系统预筛选回调读取已经安装的本地工件。设置系统调用间隔不等于已经实现后台拉取远程规则。
- 开发 token 只允许明确配置的 Debug / development 构建。生产权益客户端与 issuer 适配是后续工作。

## 真机和商业发行仍待完成

需要在自有开发团队与服务环境中完成：iPhone 签名安装、自有测试 URL 阻断/允许、初次授权与暂停恢复、系统缓存及更新、真实广告场景和主功能回归、真实 StoreKit 购买/退款/恢复、生产 Privacy Pass issuer、OHTTP relay 分发配置、后台规则更新与容量测试。

测试中的权益业务桩只用于隔离业务逻辑，不作为 Apple 购买成功的证据。当前没有可安装即生效的正式 App Store 安装包，也不承诺尚未验证的广告覆盖。

后续顺序见 [开发里程碑](development-roadmap.md)，发布要求见 [发布与恢复流程](release-runbook.md)。
