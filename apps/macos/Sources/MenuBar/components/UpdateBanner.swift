// UpdateBanner.swift — prominent one-click update banner for the menu-bar
// popover whenever a Sparkle update is available or staged to install.
import SwiftUI

public struct PopoverUpdateBanner: View {
    public let state: UpdateState
    public let onAction: () -> Void

    @State private var isHoveringButton = false

    public init(state: UpdateState, onAction: @escaping () -> Void) {
        self.state = state
        self.onAction = onAction
    }

    public var body: some View {
        HStack(spacing: 10) {
            Image(systemName: state.isReadyToInstall ? "arrow.clockwise.circle.fill" : "arrow.down.circle.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(PopoverDesign.accent)
            VStack(alignment: .leading, spacing: 2) {
                Text(UpdateCopy.bannerTitle(for: state))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(PopoverDesign.bodyColor)
                Text(UpdateCopy.bannerMessage(for: state))
                    .font(PopoverDesign.captionFont)
                    .foregroundStyle(PopoverDesign.bodyColor.opacity(0.75))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            Button(action: onAction) {
                Text(UpdateCopy.actionTitle(for: state))
                    .font(.system(size: 11, weight: .semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        Capsule()
                            .fill(PopoverDesign.accent.opacity(isHoveringButton ? 0.85 : 1.0))
                    )
                    .foregroundStyle(Color.white)
            }
            .buttonStyle(.plain)
            .onHover { isHoveringButton = $0 }
            .accessibilityLabel("\(UpdateCopy.actionTitle(for: state)) — \(UpdateCopy.bannerTitle(for: state))")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: PopoverDesign.cardCornerRadius, style: .continuous)
                .fill(PopoverDesign.accent.opacity(0.14))
        )
        .overlay(
            RoundedRectangle(cornerRadius: PopoverDesign.cardCornerRadius, style: .continuous)
                .strokeBorder(PopoverDesign.accent.opacity(0.45), lineWidth: 1)
        )
    }
}
