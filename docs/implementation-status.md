# Stilluno 开发状态

日期：2026-12-01。此页区分代码实现、机器验证与真机验证。

## 当前实现

| 模块 | 已实现 | 当前边界 |
| --- | --- | --- |
| 规则工具 | 严格输入、来源/证据快照、确定性集合、Apple 格式 Bloom、PIR 输入、签名发布和验签 | 示例为开发用途；编译器不会执行 iOS 系统匹配或替代人工验证广告效果 |
| iOS | SwiftUI、真实 NEURLFilter 扩展、可信下载、App Group 工件、全局启停、前台更新与诊断 | 真实服务与开发签名需配置；发行版本拒绝内置开发 token；StoreKit UI 尚未接入 |
| 控制面 | 原字节工件服务、开发授权、Apple SDK 验签与交易回查、SQLite 权益/撤销、最小反馈 | Apple 实际交易联调待完成；当前为单节点开发实现 |
| PIR | 固定 Apple 上游源码、Release 构建入口、实际数据库处理、基础协议 smoke | 官方示例；生产 issuer 权益接入、TLS/relay/容量待完成 |
| 更新机制 | 不可变工件、本地原子指针、重放限制、前台受控切换 | 没有宣称跨设备和 PIR 的原子切换；后台远程更新待实现 |
| 覆盖目录 | 客户端能解析签名目录；当前编译器生成空目录 | 没有已验证的真实 App 广告覆盖；目录审核发布流程待补 |

## 与方案基线的实施区别

- iOS 工程仅使用 iOS 26 基础 API。
- Bloom 使用 Node/TypeScript 对照 Apple 官方示例实现，官方 golden 数据用于回归；本地没有执行 Apple Bloom CLI。
- 当前系统预筛选回调读取已经安装的本地工件。设置系统调用间隔不等于已经实现后台拉取远程规则。
- 开发 token 只允许明确配置的 Debug / development 构建。生产权益客户端与 issuer 适配是后续工作。

## 本地验证

在 Linux / Node.js 24.22.3 执行：

- 规则测试：21 项通过，包含 Apple golden、原字节签名、重放/来源限制、工件篡改和生产证据要求。
- 控制面测试：10 项通过，包含假签名拒绝、开发/生产隔离、退款撤销、通知幂等及路径限制。
- PIR 包装脚本测试：2 项通过，验证配置边界和编译输入一致性。
- Node 跨模块 demo：真实校验→构建→签名发布→验签→HTTP 下载原字节检查通过。
- 规则与控制服务的 TypeScript 严格类型检查通过；工具脚本语法与 iOS plist 结构检查通过。
- npm audit：当前锁定依赖报告 0 项已知漏洞。Apple 库的传递依赖 jsrsasign 有维护弃用提示；这不等于已发现漏洞。

## CI 与真机

[首轮 GitHub Actions](https://github.com/Nunchakus888/stilluno/actions/runs/46683297607) 对代码提交 `7149709` 的结果：

- Node 类型检查、33 项测试与跨模块 demo 已通过。
- [官方 PIR 构建与协议检查](https://github.com/Nunchakus888/stilluno/actions/runs/46683297607/job/142770282567) 已通过：macOS 26.7.2 / Apple Swift 6.3.3，两个 Release binary 实际构建，生成 1 个 shard，处理器自带 5 次验证均返回 1 条，服务实际启动并通过 issuer/query 授权边界检查。
- iOS job 在开始编译前因 GitHub ARM64 runner 容量不足取消，没有 Swift 编译日志。CI 已切到标准 `macos-26-intel` 并固定 Xcode 26.6，继续完成 Swift 互通与模拟器构建；最终结果仍待回填。

PIR 实测输入是 1 条 synthetic `.invalid` 规则，不包含 Apple onboarding key，也没有完成 iPhone 真机过滤。后续仅修改 iOS 文件时，CI 不重复构建不受影响的 PIR；规则、Schema、基础设施、依赖锁或 CI 设置变化仍触发 PIR 完整检查。

当前执行环境没有 Xcode、Swift 或 iPhone；尚未进行真机过滤、真实 Apple 购买、OHTTP relay 分发和生产容量测试。测试中的权益业务桩仅用于隔离业务逻辑，不作为 Apple 购买成功的证据。

后续顺序见 [开发里程碑](development-roadmap.md)，发布要求见 [发布与恢复流程](release-runbook.md)。
