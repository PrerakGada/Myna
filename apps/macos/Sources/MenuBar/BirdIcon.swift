import AppKit
import SwiftUI

/// The approved full-bird identity. Images are compiled in Assets.xcassets;
/// template glyphs follow the system colour instead of painting a fixed tint.
public enum BirdIcon {
    public static let outlineName = "MynaOutline"
    public static let filledName = "MynaFilled"
    public static let artworkName = "MynaArtwork"

    public static var image: Image {
        Image(outlineName).renderingMode(.template)
    }

    public static var filledImage: Image {
        Image(filledName).renderingMode(.template)
    }

    public static var artwork: Image {
        Image(artworkName).renderingMode(.original)
    }

    /// Renders a 20×18 non-template `NSImage` for the menu bar when an update
    /// needs attention. Uses a dynamic drawing handler so `NSColor.labelColor`
    /// adapts to light/dark menu bars while the top-right badge dot keeps the
    /// crisp system accent color (SwiftUI `MenuBarExtra` drops Shape overlays).
    public static func badgedMenuBarImage(for state: IconState) -> NSImage {
        let size = NSSize(width: 20, height: 18)
        let image = NSImage(size: size, flipped: false) { rect in
            if let base = baseMenuBarImage(for: state) {
                drawTinted(base, in: rect, color: NSColor.labelColor)
            }

            let dotDiameter: CGFloat = 5.5
            let cutoutDiameter: CGFloat = 7.5
            let dotOrigin = NSPoint(
                x: rect.maxX - dotDiameter - 0.5,
                y: rect.maxY - dotDiameter - 0.5
            )
            let dotRect = NSRect(origin: dotOrigin, size: NSSize(width: dotDiameter, height: dotDiameter))
            let cutoutInset = (dotDiameter - cutoutDiameter) / 2
            let cutoutRect = dotRect.insetBy(dx: cutoutInset, dy: cutoutInset)

            if let context = NSGraphicsContext.current?.cgContext {
                context.saveGState()
                context.setBlendMode(.clear)
                context.fillEllipse(in: cutoutRect)
                context.restoreGState()
            }

            NSColor.controlAccentColor.setFill()
            NSBezierPath(ovalIn: dotRect).fill()
            return true
        }
        image.isTemplate = false
        return image
    }

    private static func baseMenuBarImage(for state: IconState) -> NSImage? {
        switch state {
        case .idle:
            return NSImage(named: outlineName)
        case .speaking:
            return NSImage(named: filledName)
        case .thinking:
            return NSImage(systemSymbolName: "ellipsis.circle", accessibilityDescription: nil)
        case .paused:
            return NSImage(systemSymbolName: "pause.circle.fill", accessibilityDescription: nil)
        case .error:
            return NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: nil)
        }
    }

    private static func drawTinted(_ source: NSImage, in bounds: NSRect, color: NSColor) {
        let targetRect = aspectFitRect(for: source.size, in: bounds)
        let tinted = NSImage(size: bounds.size, flipped: false) { _ in
            source.draw(
                in: targetRect,
                from: NSRect(origin: .zero, size: source.size),
                operation: .sourceOver,
                fraction: 1.0
            )
            color.set()
            bounds.fill(using: .sourceAtop)
            return true
        }
        tinted.draw(
            in: bounds,
            from: NSRect(origin: .zero, size: bounds.size),
            operation: .sourceOver,
            fraction: 1.0
        )
    }

    private static func aspectFitRect(for imageSize: NSSize, in bounds: NSRect) -> NSRect {
        guard imageSize.width > 0, imageSize.height > 0 else { return bounds }
        let scale = min(bounds.width / imageSize.width, bounds.height / imageSize.height)
        let width = imageSize.width * scale
        let height = imageSize.height * scale
        return NSRect(
            x: bounds.midX - width / 2,
            y: bounds.midY - height / 2,
            width: width,
            height: height
        )
    }
}

/// Outline when idle, filled while reading. Processing/pause/error retain
/// their existing system status symbols. No TimelineView or per-frame work.
public struct BirdIconView: View {
    public let state: IconState
    public let suppressAnimation: Bool
    public let hasUpdateBadge: Bool
    public let updateTooltip: String?

    public init(
        state: IconState,
        suppressAnimation: Bool = false,
        hasUpdateBadge: Bool = false,
        updateTooltip: String? = nil
    ) {
        self.state = state
        self.suppressAnimation = suppressAnimation
        self.hasUpdateBadge = hasUpdateBadge
        self.updateTooltip = updateTooltip
    }

    public var body: some View {
        Group {
            if hasUpdateBadge {
                Image(nsImage: BirdIcon.badgedMenuBarImage(for: state))
                    .renderingMode(.original)
            } else {
                baseGlyph
            }
        }
        .frame(width: 20, height: 18)
        .accessibilityLabel(accessibilityLabelText)
        .accessibilityValue(state.rawValue)
    }

    @ViewBuilder
    private var baseGlyph: some View {
        switch state {
        case .idle:
            BirdIcon.image.resizable().scaledToFit()
        case .speaking:
            BirdIcon.filledImage.resizable().scaledToFit()
        case .thinking:
            if #available(macOS 14.0, *), !suppressAnimation {
                Image(systemName: "ellipsis.circle")
                    .symbolEffect(.pulse, options: .repeating)
            } else {
                Image(systemName: "ellipsis.circle")
            }
        case .paused:
            Image(systemName: "pause.circle.fill")
        case .error:
            Image(systemName: "exclamationmark.triangle.fill")
        }
    }

    private var accessibilityLabelText: String {
        if let updateTooltip {
            return "Myna \(state.rawValue), \(updateTooltip)"
        }
        return "Myna \(state.rawValue)"
    }
}
