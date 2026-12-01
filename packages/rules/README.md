# @stilluno/rules

Node 24 原生 TypeScript 规则构建和签名发布工具。仓库根目录先执行 `npm ci`；运行 `node packages/rules/src/cli.ts --help` 查看完整命令。

- 完整流程、输入约束与未完成的真机验证见 [规则工具说明](../../docs/rule-tooling.md)。
- `npm run test -w @stilluno/rules`：安全边界、确定性、发布闭环与 Apple 官方 Bloom golden。
- `npm run check -w @stilluno/rules`：TypeScript 类型检查。
- 库入口为 `src/index.ts`，只使用可擦除 TypeScript 语法，运行时无需打包器。

本工具不执行 iOS URL 语义用例，不把 `testedAppRefs` 当作匹配范围，不从测试数据生成支持应用宣传。当前 catalog 的 `entries` 保持为空。

Bloom 算法与字段来自 Apple 官方示例，许可保存在 [Apple-Sample-Code.txt](licenses/Apple-Sample-Code.txt)。本工具是独立 TypeScript 实现，未在这里运行 Apple macOS 编译器或 iPhone。
