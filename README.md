# Stilluno · 静一

[![CI](https://github.com/Nunchakus888/stilluno/actions/workflows/ci.yml/badge.svg)](https://github.com/Nunchakus888/stilluno/actions/workflows/ci.yml)

**让常用 App 少一点打扰。** 面向 iPhone 的广告过滤与规则维护项目。

Stilluno 将规则编译、签名分发与原生 iOS 客户端连接起来。用户侧以一个 App、全局启停和更新状态为中心；开发侧维护规则来源、验证证据与兼容性。

> **当前为 v0.1 开发实现。** 仓库包含原生客户端源码、规则工具和服务端代码，尚不是可安装的 App Store 产品。默认示例不能启用系统过滤；真实广告效果、真机行为及分发资格需要独立验收。具体结果见 [开发状态](docs/implementation-status.md)。

## 已通过的验证

[代码提交 `4db4f32` 的 CI](https://github.com/Nunchakus888/stilluno/actions/runs/46692173354) 已通过：33 项 Node 测试、12 项 Swift 测试（包含真实 Node 签名工件互通），以及 iOS App 与过滤扩展的完整模拟器构建。Apple 官方 PIR 的 Release 构建、数据处理和基础协议检查也有[单独的成功记录](https://github.com/Nunchakus888/stilluno/actions/runs/46683297607/job/142770282567)。这些结果不替代真机广告效果与分发验收。

## 快速开始

需要 Node.js 24 与 Git。在仓库根目录执行：

```bash
npm ci
npm run check
npm test
npm run demo
```

`demo` 运行真实的规则校验、Bloom/PIR 数据构建、Ed25519 密钥生成、签名发布、离线验签和本地 HTTP 工件校验。每次生成独立的 `.work/demo/` 目录，并写入 `.work/demo/latest.json`；密钥与构建输出均不入库。该流程使用明确标记为开发用途的 `.invalid` 示例，不会产生真实广告覆盖。

启动控制服务：

```bash
npm start --workspace=@stilluno/control
```

默认监听 `127.0.0.1:8787`。打开 `http://127.0.0.1:8787/health` 查看状态。授权接口需要自行配置开发凭据或完整的 Apple 验签参数，未配置时返回禁用状态。详细命令见 [后端开发](docs/backend-development.md)。

## iOS 开发

在 Mac 上安装 Xcode 26 或更新版本，以及 XcodeGen 2.44 或更新版本。项目部署目标为 **iOS 26.0**。

```bash
cd apps/ios
swift test --package-path Packages/StillunoCore
xcodegen generate
xcodebuild -project Stilluno.xcodeproj -scheme Stilluno \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
open Stilluno.xcodeproj
```

模拟器编译检查验证工程、类型与链接。实际过滤必须在配置了开发团队、App Group、服务地址和可信规则的 iPhone 上验证。未配置的 App 会提示配置缺失，不显示“保护已开启”。具体配置见 [iOS 开发](docs/ios-development.md)。

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| `apps/ios/` | SwiftUI App、NEURLFilter 扩展、共享安全核心、XcodeGen 工程 |
| `packages/rules/` | 规则校验、确定性数据集、Apple 格式 Bloom、签名发布与验签 CLI |
| `services/control/` | 工件分发、开发授权、Apple 服务端交易校验、最小化反馈 |
| `infra/` | 固定版本 Apple PIR 示例的开发部署入口 |
| `schemas/` | 规则与发布清单的数据契约 |
| `examples/` | 明确不可用于生产的示例输入 |
| `fixtures/` | URL 语义回归数据 |
| `tools/` | 跨模块演示与 CI 工具 |
| `docs/` | 技术方案、开发说明、验收与发布流程 |

## 已选择的产品边界

- 基于 Apple `NEURLFilter`，无需安装 MITM 根证书。
- 首版维护一个全局规则集；“在哪些 App 测过”是效果证据，不是按 App 隔离的开关。
- 客户端先验证发布签名、来源、序号和文件摘要，再安装工件。服务器下发规则数据，不执行远程脚本。
- 支持目录初始为空；只有经过实际验证的场景才进入正式覆盖目录。
- 不展示无法从系统可靠取得的“今天拦截了多少广告”数字。
- 客户端更新和 PIR 服务部署需要协调验收。此实现不声称两者瞬时原子切换。

## 开发文档

- [技术方案与产品决策](docs/technical-plan.md)
- [当前实现与验证状态](docs/implementation-status.md)
- [数据契约](docs/contracts.md)
- [规则工具](docs/rule-tooling.md)
- [iOS 开发](docs/ios-development.md)
- [后端与 PIR 开发](docs/backend-development.md)
- [发布与回退流程](docs/release-runbook.md)
- [开发里程碑](docs/development-roadmap.md)

## 开源基础与授权

上游版本记录在 [UPSTREAMS.json](UPSTREAMS.json)，复用范围与许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。Apple 示例为协议和算法基础，Phosphor 用于客户端设计参考。第三方广告规则的来源、许可证和验证证据需要逐项审核。

本仓库暂未为 Stilluno 原创部分授予统一开源许可证；第三方材料遵循各自许可证。商业发布前应由项目所有者确定原创代码的授权方式。
