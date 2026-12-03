#if os(macOS)
import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Sharing on the Mac goes through AppKit's own share picker, given plain items: the log as an `NSString` and a video
/// as its file `NSURL`. SwiftUI's `ShareLink` is not used here because it wraps every item in an `NSItemProvider`
/// built from `Transferable`, so a share extension gets the log only as a `public.utf8-plain-text` attachment and
/// never as the item's `attributedContentText`. Telegram's extension takes text only from `attributedContentText`
/// and attachments only when they load as a URL or an image. With the log, its «Отправить» did nothing, its sheet
/// would not close, and the app had to be force-quit.
enum MacShareItem {
    /// Text, with a title for the picker's header («Тренировка 5 нояб.») and a subject for Mail.
    case text(String, title: String, subject: String? = nil)
    case file(URL)
    /// A video with its caption (Telegram, Messages and Mail take the text with the file).
    case video(URL, caption: String)

    /// What AppKit gets: a title goes with the text in `NSPreviewRepresentingActivityItem`, which AppKit unwraps
    /// before it builds the extension's input. The text reaches extensions as `attributedContentText`.
    var pickerItems: [Any] {
        switch self {
        case let .text(text, title, _):
            [NSPreviewRepresentingActivityItem(item: text as NSString, title: title, image: nil, icon: nil)]
        case let .file(url):
            [url as NSURL]
        case let .video(url, caption):
            // The file alone: with a text item beside it Telegram for Mac sent only the text (2026-11-19). The title is
            // in the file's name, the picker's header and Mail's subject, and on the clipboard for the caption.
            [NSPreviewRepresentingActivityItem(item: url as NSURL, title: caption, image: nil, icon: nil)]
        }
    }

    var subject: String? {
        switch self {
        case let .text(_, _, subject): subject
        case let .video(_, caption): caption
        case .file: nil
        }
    }

    /// The file, when it is a video: Telegram gets it through ⌘V (see `TelegramVideoPaste`).
    var video: URL? {
        guard case let .file(url) = self, UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true
        else { return nil }
        return url
    }
}

/// Shows the picker next to a view of the window (the button that asked, or a point inside a bigger view). It keeps
/// the picker while it is open and gives the chosen service the subject (Mail's «Тема»).
@MainActor
final class MacShareAnchor: NSObject, NSSharingServicePickerDelegate {
    fileprivate weak var view: NSView?
    private var picker: NSSharingServicePicker?
    private var subject: String?
    /// A video being shared: Telegram's item in the picker copies it for ⌘V instead.
    private var video: URL?

    /// Under the whole anchor view (a button), or, with `atPointer`, where the pointer is (a row's context menu:
    /// the menu is gone by then, and the picker opens where it was).
    func show(_ item: MacShareItem, atPointer: Bool = false) {
        guard let view, let window = view.window else { return }
        var rect = view.bounds
        if atPointer {
            let point = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
            // A rect of no size counts as none: the picker would open from the whole view.
            if view.bounds.contains(point) { rect = NSRect(x: point.x - 1, y: point.y - 1, width: 2, height: 2) }
        }
        let picker = NSSharingServicePicker(items: item.pickerItems)
        picker.delegate = self
        self.picker = picker
        subject = item.subject
        video = item.video
        picker.show(relativeTo: rect, of: view, preferredEdge: .minY)
    }

    // AppKit calls these on the main thread, from the picker shown above and the service it starts.

    nonisolated func sharingServicePicker(_ picker: NSSharingServicePicker, didChoose service: NSSharingService?) {
        MainActor.assumeIsolated {
            if let service, let subject { service.subject = subject }
            if let service { print("[share] \(service.title)") }
        }
    }

    nonisolated func sharingServicePicker(_ picker: NSSharingServicePicker,
                                          delegateFor sharingService: NSSharingService) -> NSSharingServiceDelegate? {
        self
    }

    /// With a video, Telegram's own item (its share extension, which sends every file as a document) is swapped for
    /// one under the same name and icon that copies the video and brings Telegram forward (`TelegramVideoPaste`).
    nonisolated func sharingServicePicker(_ picker: NSSharingServicePicker, sharingServicesForItems items: [Any],
                                          proposedSharingServices proposedServices: [NSSharingService]) -> [NSSharingService] {
        MainActor.assumeIsolated {
            guard let video, let telegram = TelegramVideoPaste.app else { return proposedServices }
            return proposedServices.map { service in
                guard TelegramVideoPaste.isTelegramExtension(service) else { return service }
                return NSSharingService(title: service.title, image: service.image,
                                        alternateImage: service.alternateImage) { [weak self] in
                    TelegramVideoPaste.start(video, telegram: telegram, window: self?.view?.window)
                }
            }
        }
    }
}

extension MacShareAnchor: NSSharingServiceDelegate {
    /// An extension's window (Telegram's chat list) opens as a sheet on the window that asked, as ShareLink's did,
    /// not as a panel in the middle of the screen.
    nonisolated func sharingService(_ sharingService: NSSharingService, sourceWindowForShareItems items: [Any],
                                    sharingContentScope: UnsafeMutablePointer<NSSharingService.SharingContentScope>) -> NSWindow? {
        MainActor.assumeIsolated { view?.window }
    }

    nonisolated func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
        MainActor.assumeIsolated { print("[share] \(sharingService.title): sent") }
    }

    nonisolated func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: Error) {
        MainActor.assumeIsolated { print("[share] \(sharingService.title): \(error.localizedDescription)") }
    }
}

/// Telegram for Mac (13.2, November 2026) sends whatever its share extension gets as a document: its extension
/// knows images and files only, so a video arrives as a file to download (the user's complaint). Pasted or dropped into
/// a chat, the same file opens Telegram's own sending window: a video there goes as a video (compressed, played in the
/// chat), with a caption field. So its item in our picker copies the video and opens Telegram, once explained.
@MainActor
enum TelegramVideoPaste {
    private static let bundleID = "ru.keepcoder.Telegram"
    /// «Больше не показывать» under the explanation.
    private static let hintSuppressedKey = "telegramVideoPasteHintSuppressed"

    /// Telegram for Mac, when installed.
    static var app: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) }

    /// Its share extension in the picker (`ru.keepcoder.Telegram.TelegramShare`). AppKit has no public name for a
    /// service, so the title is the fallback.
    static func isTelegramExtension(_ service: NSSharingService) -> Bool {
        if service.responds(to: NSSelectorFromString("name")), let name = service.value(forKey: "name") as? String {
            return name.hasPrefix(bundleID + ".")
        }
        return service.title == "Telegram"
    }

    /// «Вставьте видео в Telegram» over the window that asked, unless turned off; then the video goes to the clipboard
    /// and Telegram comes forward.
    static func start(_ video: URL, telegram: URL, window: NSWindow?) {
        guard !UserDefaults.standard.bool(forKey: hintSuppressedKey), let window else {
            paste(video, telegram: telegram)
            return
        }
        let alert = NSAlert()
        alert.messageText = String(localized: "Paste the Video in Telegram")
        alert.informativeText = String(localized: "The video will be copied. Open a chat in Telegram and press ⌘V: Telegram sends it as a video, compressed and playable in the chat, and the caption is typed there. Telegram’s share menu would send a file.")
        alert.addButton(withTitle: String(localized: "Open Telegram"))
        alert.addButton(withTitle: String(localized: "Cancel"))
        alert.showsSuppressionButton = true
        alert.beginSheetModal(for: window) { response in
            guard response == .alertFirstButtonReturn else { return }
            if alert.suppressionButton?.state == .on { UserDefaults.standard.set(true, forKey: hintSuppressedKey) }
            paste(video, telegram: telegram)
        }
    }

    /// The file itself on the clipboard (`public.file-url`, what Telegram's ⌘V reads), then Telegram in front.
    private static func paste(_ video: URL, telegram: URL) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.writeObjects([video as NSURL])
        print("[share] Telegram: \(video.lastPathComponent) copied for ⌘V")
        NSWorkspace.shared.openApplication(at: telegram, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if let error { print("[share] Telegram didn’t open: \(error.localizedDescription)") }
        }
    }
}

/// The NSView a `MacShareAnchor` shows its picker from: put behind the button (or the table) as a background.
struct MacShareAnchorView: NSViewRepresentable {
    let anchor: MacShareAnchor

    func makeNSView(context: Context) -> NSView {
        let view = NSView(frame: .zero)
        anchor.view = view
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {
        anchor.view = view
    }
}

/// «Отправить…»: a button that opens the share picker under itself. Styles, shortcuts and help go on it as on any
/// button.
struct MacShareButton<Label: View>: View {
    private let item: () -> MacShareItem
    private let label: Label
    @State private var anchor = MacShareAnchor()

    /// `item` is read on the click: a long log is formatted only when it is sent.
    init(_ item: @autoclosure @escaping () -> MacShareItem, @ViewBuilder label: () -> Label) {
        self.item = item
        self.label = label()
    }

    var body: some View {
        Button { anchor.show(item()) } label: { label }
            .background(MacShareAnchorView(anchor: anchor))
    }
}
#endif
