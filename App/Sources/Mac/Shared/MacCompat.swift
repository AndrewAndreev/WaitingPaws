#if os(macOS)
import AppKit
import SwiftUI

// The Mac app runs on macOS 14 and later and is drawn for macOS 26 and later. Everything newer than macOS 14 that the
// Mac screens use goes through here: with the API there, exactly that API; without it, the closest thing macOS 14–15
// have. On macOS 26 and later nothing here changes a pixel (compared screen by screen, 2026-12-29).

// MARK: - Glass (macOS 26)

/// The kinds of Liquid Glass the Mac app uses, by name: `Glass` itself exists only on macOS 26.
enum MacGlass {
    case regular
    case regularInteractive
    /// Clear glass over a view's own fill (the coloured HUD buttons).
    case clearInteractive
    case regularTinted(Color)
    case clearTinted(Color)

    @available(macOS 26, *)
    var glass: Glass {
        switch self {
        case .regular: .regular
        case .regularInteractive: .regular.interactive()
        case .clearInteractive: .clear.interactive()
        case .regularTinted(let color): .regular.tint(color)
        case .clearTinted(let color): .clear.tint(color)
        }
    }
}

extension View {
    /// Liquid Glass; before macOS 26 a material of the same shape with a hairline, as on iOS 17–18 (`glassPanel`).
    @ViewBuilder
    func macGlass<S: Shape>(_ style: MacGlass, in shape: S) -> some View {
        if #available(macOS 26, *) {
            glassEffect(style.glass, in: shape)
        } else {
            switch style {
            case .clearInteractive:
                // The fill is the button; the glass only gave it an edge.
                overlay(shape.stroke(.white.opacity(0.10), lineWidth: 1))
            case .regular, .regularInteractive:
                background(.regularMaterial, in: shape)
                    .overlay(shape.stroke(.white.opacity(0.10), lineWidth: 1))
            case .regularTinted(let color):
                background(color, in: shape)
                    .background(.regularMaterial, in: shape)
                    .overlay(shape.stroke(.white.opacity(0.10), lineWidth: 1))
            case .clearTinted:
                // Clear glass darkened to 80 % shows the picture's colours; a dark material is what reads as well.
                background(.black.opacity(0.35), in: shape)
                    .background(.ultraThinMaterial, in: shape)
                    .overlay(shape.stroke(.white.opacity(0.10), lineWidth: 1))
            }
        }
    }
}

/// `GlassEffectContainer`, or just its content where there is no glass to blend.
struct MacGlassContainer<Content: View>: View {
    var spacing: CGFloat
    @ViewBuilder var content: Content

    var body: some View {
        if #available(macOS 26, *) {
            GlassEffectContainer(spacing: spacing) { content }
        } else {
            content
        }
    }
}

// MARK: - Pointers (macOS 15)

/// The resize pointers of the app's draggable edges.
enum MacResizePointer {
    /// A column's edge (panel, split view).
    case column
    /// A block's trailing edge on a timeline.
    case trailingEdge

    @available(macOS 15, *)
    var style: PointerStyle {
        switch self {
        case .column: .columnResize
        case .trailingEdge: .frameResize(position: .trailing)
        }
    }
}

extension View {
    /// The pointer over this view.
    @ViewBuilder
    func macPointer(_ pointer: MacResizePointer) -> some View {
        if #available(macOS 15, *) {
            pointerStyle(pointer.style)
        } else {
            modifier(LegacyResizeCursor())
        }
    }

    /// The pointer over this view while `active` (a drag under way keeps it wherever the mouse goes).
    @ViewBuilder
    func macPointer(_ pointer: MacResizePointer, while active: Bool) -> some View {
        if #available(macOS 15, *) {
            pointerStyle(active ? pointer.style : nil)
        } else {
            onChange(of: active) { _, active in
                if active { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
        }
    }
}

private struct LegacyResizeCursor: ViewModifier {
    @State private var inside = false

    func body(content: Content) -> some View {
        content
            .onHover { over in
                guard over != inside else { return }
                inside = over
                if over { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
            .onDisappear {
                guard inside else { return }
                inside = false
                NSCursor.pop()
            }
    }
}

// MARK: - Scroll position (macOS 15)

/// Where a horizontal scroll view stands and where to take it, in points: `ScrollPosition`, or the scroll view itself
/// before macOS 15.
struct MacScrollPosition {
    /// `ScrollPosition`, which a property can't name while macOS 14 is supported.
    private var storage: Any?
    fileprivate var request = LegacyRequest()

    fileprivate struct LegacyRequest: Equatable {
        var x: CGFloat = 0
        var number = 0
    }

    init() {
        if #available(macOS 15, *) { storage = ScrollPosition() }
    }

    @available(macOS 15, *)
    fileprivate var modern: ScrollPosition {
        get { storage as? ScrollPosition ?? ScrollPosition() }
        set { storage = newValue }
    }

    mutating func scrollTo(x: CGFloat) {
        if #available(macOS 15, *) {
            modern.scrollTo(x: x)
        } else {
            request = LegacyRequest(x: x, number: request.number + 1)
        }
    }
}

extension View {
    /// On a horizontal `ScrollView`: follows and moves its position.
    @ViewBuilder
    func macScrollPosition(_ position: Binding<MacScrollPosition>, onScroll: @escaping (CGFloat) -> Void) -> some View {
        if #available(macOS 15, *) {
            scrollPosition(position.modern)
                .onScrollGeometryChange(for: CGFloat.self, of: { $0.contentOffset.x }) { _, x in onScroll(x) }
        } else {
            self
        }
    }

    /// The same before macOS 15, on the scroll view's content: only from there AppKit's scroll view can be found.
    @ViewBuilder
    func macScrollContent(_ position: MacScrollPosition, onScroll: @escaping (CGFloat) -> Void) -> some View {
        if #available(macOS 15, *) {
            self
        } else {
            background(LegacyScroller(request: position.request, onScroll: onScroll))
        }
    }
}

private struct LegacyScroller: NSViewRepresentable {
    var request: MacScrollPosition.LegacyRequest
    var onScroll: (CGFloat) -> Void

    func makeNSView(context: Context) -> ScrollerView { ScrollerView() }

    func updateNSView(_ view: ScrollerView, context: Context) {
        view.onScroll = onScroll
        guard view.request != request else { return }
        view.request = request
        // After this update's layout: a zoom widens the content in the same update, and the old width would clamp it.
        DispatchQueue.main.async { [weak view] in view?.scroll() }
    }

    final class ScrollerView: NSView {
        var request = MacScrollPosition.LegacyRequest()
        var onScroll: ((CGFloat) -> Void)?
        private var observer: NSObjectProtocol?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observer.map(NotificationCenter.default.removeObserver)
            observer = nil
            guard window != nil, let clip = enclosingScrollView?.contentView else { return }
            clip.postsBoundsChangedNotifications = true
            observer = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: clip,
                                                              queue: .main) { [weak self, weak clip] _ in
                MainActor.assumeIsolated {
                    guard let clip else { return }
                    self?.onScroll?(clip.bounds.minX)
                }
            }
        }

        deinit { observer.map(NotificationCenter.default.removeObserver) }

        func scroll() {
            guard let scrollView = enclosingScrollView, let document = scrollView.documentView else { return }
            let clip = scrollView.contentView
            let x = min(max(0, request.x), max(0, document.frame.width - clip.bounds.width))
            clip.scroll(to: NSPoint(x: x, y: clip.bounds.minY))
            scrollView.reflectScrolledClipView(clip)
        }
    }
}

// MARK: - Windows and toolbars (macOS 15)

extension View {
    /// The window's own background.
    @ViewBuilder
    func macWindowBackground(_ material: Material) -> some View {
        if #available(macOS 15, *) {
            containerBackground(material, for: .window)
        } else {
            background(material)
        }
    }

    /// A field in the toolbar: macOS 26 puts it in glass, before that it has no edge of its own.
    @ViewBuilder
    func macToolbarField() -> some View {
        if #available(macOS 26, *) {
            self
        } else {
            frame(height: 26)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
    }

    /// No bar behind the window's toolbar.
    @ViewBuilder
    func macToolbarBackgroundHidden() -> some View {
        if #available(macOS 15, *) {
            toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        } else {
            toolbarBackground(.hidden, for: .windowToolbar)
        }
    }

    /// No title in the toolbar (the window keeps it for the Window menu and VoiceOver).
    @ViewBuilder
    func macToolbarWithoutTitle() -> some View {
        if #available(macOS 15, *) {
            toolbar(removing: .title)
        } else {
            background(LegacyWindowBehavior(restorable: true, hidesTitle: true))
        }
    }

    /// What `macToolbarIconsOnly` and `macOpenedByAppOnly` say about a window's scene, before macOS 15 set on the
    /// window itself.
    @ViewBuilder
    func macWindowBehavior(restorable: Bool = true) -> some View {
        if #available(macOS 15, *) {
            self
        } else {
            background(LegacyWindowBehavior(restorable: restorable))
        }
    }
}

extension Scene {
    /// The toolbar shows icons only, without AppKit's menu for the display mode.
    func macToolbarIconsOnly() -> some Scene {
        if #available(macOS 15, *) {
            return windowToolbarLabelStyle(fixed: .iconOnly)
        } else {
            return self
        }
    }

    /// Opened by the app only: not at launch, not restored from last time.
    func macOpenedByAppOnly() -> some Scene {
        if #available(macOS 15, *) {
            return defaultLaunchBehavior(.suppressed).restorationBehavior(.disabled)
        } else {
            return self
        }
    }
}

private struct LegacyWindowBehavior: NSViewRepresentable {
    var restorable: Bool
    var hidesTitle = false

    func makeNSView(context: Context) -> HookView {
        let view = HookView()
        view.restorable = restorable
        view.hidesTitle = hidesTitle
        return view
    }

    func updateNSView(_ view: HookView, context: Context) { view.apply() }

    final class HookView: NSView {
        var restorable = true
        var hidesTitle = false

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            // SwiftUI puts the toolbar on the window after its content.
            DispatchQueue.main.async { [weak self] in self?.apply() }
        }

        func apply() {
            guard let window else { return }
            if !restorable { window.isRestorable = false }
            if hidesTitle, window.titleVisibility != .hidden { window.titleVisibility = .hidden }
            if let toolbar = window.toolbar, toolbar.displayMode != .iconOnly {
                toolbar.displayMode = .iconOnly
                toolbar.allowsUserCustomization = false
            }
        }
    }
}
#endif
