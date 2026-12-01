import SwiftUI
import UIKit

enum Copy {
    static func text(_ chinese: String, _ english: String) -> String {
        Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true ? chinese : english
    }
}

@MainActor
struct HomeView: View {
    @Bindable var filter: FilterController
    @State private var copied = false

    private let accent = Color(red: 0.18, green: 0.38, blue: 0.34)

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    header
                    statusCard
                    if !filter.isConfigured { setupCard }
                    if let code = filter.lastErrorCode { errorCard(code) }
                    updateCard
                    supportCard
                    privacyCard
                    diagnosticsCard
                    Text(Copy.text("开发预览 · 仅适用于 iOS 26 及以上版本", "Developer preview · Requires iOS 26 or later"))
                        .font(.caption).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                }
                .padding(24)
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .toolbar(.hidden, for: .navigationBar)
            .tint(accent)
        }
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 7) {
                Text(Copy.text("静一", "Stilluno")).font(.system(size: 36, weight: .semibold, design: .rounded))
                Text(Copy.text("让日常，安静一点。", "A little quieter, every day."))
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "leaf")
                .font(.system(size: 28, weight: .light))
                .foregroundStyle(accent).padding(14)
                .background(accent.opacity(0.09), in: Circle())
                .accessibilityHidden(true)
        }
        .padding(.top, 16)
    }

    private var statusCard: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack(spacing: 14) {
                Image(systemName: filter.isRunning ? "shield.lefthalf.filled" : "pause.circle")
                    .font(.system(size: 34, weight: .light))
                    .foregroundStyle(filter.isRunning ? accent : .secondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 5) {
                    Text(statusTitle).font(.title3.weight(.semibold))
                    Text(statusSubtitle).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if filter.isBusy { ProgressView().accessibilityLabel(Copy.text("正在处理", "Working")) }
            }
            Divider()
            Toggle(isOn: Binding(get: { filter.desiredEnabled }, set: { enabled in
                filter.requestEnabled(enabled)
            })) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(Copy.text("全局过滤", "Global filtering")).font(.headline)
                    Text(Copy.text("随时暂停，恢复正常访问", "Pause whenever you need to restore access"))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .disabled(!filter.isConfigured && !filter.desiredEnabled)
            .accessibilityHint(Copy.text("开启前会准备并验证规则，需要系统授权。", "Prepares verified rules before asking for system permission."))
        }
        .card()
    }

    private var statusTitle: String {
        if filter.isBusy { return Copy.text("正在处理…", "Working…") }
        if filter.lastErrorCode != nil { return Copy.text("需要检查", "Needs attention") }
        if !filter.isConfigured { return Copy.text("等待开发配置", "Waiting for setup") }
        if filter.isRunning { return Copy.text("系统过滤运行中", "System filter running") }
        if filter.systemStatus == .starting { return Copy.text("正在启动", "Starting") }
        if filter.systemStatus == .stopping { return Copy.text("正在暂停", "Stopping") }
        if filter.systemEnabled { return Copy.text("系统尚未运行", "System filter is not running") }
        if filter.systemStatus == .running { return Copy.text("正在暂停", "Stopping") }
        if filter.release == nil { return Copy.text("准备启用", "Ready to prepare") }
        return Copy.text("已暂停", "Paused")
    }

    private var statusSubtitle: String {
        if !filter.isConfigured {
            return Copy.text("此构建尚未连接可用服务，暂不能开启。", "This build has no usable service configuration yet.")
        }
        if filter.isRunning {
            return Copy.text("状态来自 iOS。实际去广告范围以验证目录为准。", "Status is reported by iOS. Coverage depends on the verified catalog.")
        }
        if filter.lastErrorCode != nil {
            return Copy.text("请查看下方说明；当前系统状态可在诊断中确认。", "See the details below. Diagnostics show the current system state.")
        }
        return Copy.text("开启时先校验规则，再请求 iOS 启用过滤。", "Enabling verifies the rules, then asks iOS to start filtering.")
    }

    private var setupCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(Copy.text("这是开发预览", "This is a developer preview"), systemImage: "hammer")
                .font(.headline)
            Text(Copy.text("默认示例地址与占位凭据不会启用过滤。开发者配置真实服务、签名公钥和 App Group 后，才能在真机验证。", "Example addresses and placeholder credentials cannot enable filtering. A developer must configure real services, signing keys, and an App Group before device validation."))
                .font(.subheadline).foregroundStyle(.secondary)
        }
        .card()
    }

    private func errorCard(_ code: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(Copy.text("本次操作未完成", "The operation did not complete"), systemImage: "exclamationmark.circle")
                .font(.headline)
            Text(Copy.text("请检查网络后重试。如有页面无法正常打开，可以先暂停过滤。", "Check your connection and try again. If a page stops working, pause filtering first."))
                .font(.subheadline).foregroundStyle(.secondary)
            Text(code).font(.caption.monospaced()).textSelection(.enabled)
        }
        .card()
    }

    private var updateCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label(Copy.text("规则维护", "Rule updates"), systemImage: "arrow.triangle.2.circlepath")
                .font(.headline)
            if let release = filter.release {
                LabeledContent(Copy.text("本地版本", "Local release"), value: release.manifest.releaseId)
                    .font(.subheadline)
                if let date = filter.lastCheckedAt {
                    LabeledContent(Copy.text("上次检查", "Last check")) {
                        Text(date, format: .dateTime.month().day().hour().minute())
                    }.font(.caption).foregroundStyle(.secondary)
                }
            } else {
                Text(Copy.text("尚未下载可用规则。", "No usable rules have been downloaded."))
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Text(Copy.text("当前版本在 App 内检查更新。应用更新时可能短暂暂停过滤。", "This version checks for updates while the app is open. Applying an update may briefly pause filtering."))
                .font(.caption).foregroundStyle(.secondary)
            Button {
                filter.requestUpdate()
            } label: {
                Text(Copy.text("检查并准备规则", "Check and prepare rules"))
                    .frame(maxWidth: .infinity).padding(.vertical, 5)
            }
            .buttonStyle(.bordered)
            .disabled(!filter.isConfigured || filter.isBusy)
        }
        .card()
    }

    private var supportCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label(Copy.text("验证目录", "Verified catalog"), systemImage: "checklist").font(.headline)
                Spacer()
                Text("\(filter.catalog.count)").font(.caption.monospacedDigit())
                    .padding(.horizontal, 9).padding(.vertical, 4).background(.quaternary, in: Capsule())
            }
            if filter.catalog.isEmpty {
                Text(Copy.text("暂无已验证的 App 场景", "No app scenarios verified yet")).font(.subheadline.weight(.medium))
                Text(Copy.text("这里将展示经过真机测试的版本和场景。它是效果记录，过滤规则仍然全局生效。", "This will show device-tested versions and scenarios. It records coverage; filtering remains global."))
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(filter.catalog) { entry in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(entry.name).font(.subheadline.weight(.semibold))
                        Text(entry.appVersion + " · " + entry.scenario).font(.caption).foregroundStyle(.secondary)
                        Text(entry.lastVerifiedAt).font(.caption2).foregroundStyle(.secondary)
                        ForEach(entry.limitations, id: \.self) { Text($0).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
        .card()
    }

    private var privacyCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(Copy.text("更少打扰，也更少收集", "Less interruption. Less collection."), systemImage: "hand.raised")
                .font(.headline)
            Text(Copy.text("无需安装 HTTPS 证书。此版本不收集浏览记录，也不展示无法核实的拦截次数。", "No HTTPS certificate installation. This version does not collect browsing history or display unverified blocking counts."))
                .font(.subheadline).foregroundStyle(.secondary)
        }
        .card()
    }

    private var diagnosticsCard: some View {
        DisclosureGroup(Copy.text("运行诊断", "Diagnostics")) {
            VStack(alignment: .leading, spacing: 14) {
                Text(filter.diagnostics).font(.caption.monospaced()).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    UIPasteboard.general.string = filter.diagnostics
                    copied = true
                } label: {
                    Label(copied ? Copy.text("已复制", "Copied") : Copy.text("复制诊断", "Copy diagnostics"), systemImage: "doc.on.doc")
                }
                .buttonStyle(.bordered)
                Text(Copy.text("诊断不包含访问网址、令牌或个人身份。", "Diagnostics contain no browsing URLs, tokens, or personal identity."))
                    .font(.caption2).foregroundStyle(.secondary)
            }.padding(.top, 12)
        }
        .font(.subheadline.weight(.medium))
        .card()
    }
}

private extension View {
    func card() -> some View {
        padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 22))
    }
}
