import SwiftUI

/// «Поделиться» for a recording. On the iPhone, UIKit's share sheet gets the file itself, so share extensions see a
/// movie (`public.mpeg-4`): Telegram sends it as a video, compressed and playable in the chat. SwiftUI's
/// `ShareLink(item: url)` handed it over as a file URL, and Telegram sent a file. The training's title goes to Telegram
/// alone, as a message of its own after the video: Telegram takes a caption only from its own comment field, and it
/// sends any text it is given as a separate message. On the Mac it is `MacShareButton`, whose Telegram item copies the
/// video for ⌘V instead (`MacShareAnchor`).
struct VideoShareButton<Label: View>: View {
    let url: URL
    /// The training's title, for Telegram; none for a recording without a training.
    var title: String?
    private let label: Label

    init(_ url: URL, title: String? = nil, @ViewBuilder label: () -> Label) {
        self.url = url
        self.title = title?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.label = label()
    }

    #if os(iOS)
    @State private var anchor = VideoShareAnchor()

    var body: some View {
        Button { anchor.show(url, title: title) } label: { label }
            .background(VideoShareAnchorView(anchor: anchor))
            #if DEBUG
            // `--demo-share-video` (with `--demo-scroll-bottom`): the share sheet opens by itself, for checks without taps.
            .task {
                guard CommandLine.arguments.contains("--demo-share-video") else { return }
                try? await Task.sleep(for: .seconds(2.5))
                anchor.show(url, title: title)
            }
            #endif
    }
    #else
    var body: some View {
        MacShareButton(.file(url)) { label }
    }
    #endif
}

#if os(iOS)
import UIKit

/// Shows the share sheet over the screen the button is on, as a popover from the button where there is room (iPad).
@MainActor
final class VideoShareAnchor {
    fileprivate weak var view: UIView?

    func show(_ url: URL, title: String?) {
        guard let view, var presenter = view.window?.rootViewController else { return }
        while let presented = presenter.presentedViewController, !presented.isBeingDismissed { presenter = presented }
        var items: [Any] = [VideoActivityItem(url: url)]
        if let title, !title.isEmpty { items.append(TelegramTitleItem(title: title)) }
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = view
        controller.popoverPresentationController?.sourceRect = view.bounds
        controller.completionWithItemsHandler = { activity, completed, _, error in
            let outcome = error.map { $0.localizedDescription } ?? (completed ? "sent" : "cancelled")
            print("[share] \(activity?.rawValue ?? "none"): \(outcome)")
        }
        presenter.present(controller, animated: true)
    }
}

/// The video as its file URL: UIKit gives every app the file under its own type (a movie), and Photos' «Сохранить
/// видео» stays in the sheet.
private final class VideoActivityItem: NSObject, UIActivityItemSource {
    let url: URL

    init(url: URL) { self.url = url }

    func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { url }

    func activityViewController(_ controller: UIActivityViewController,
                                itemForActivityType activityType: UIActivity.ActivityType?) -> Any? { url }
}

/// The training's title, given to Telegram only (`ph.telegra.Telegraph.Share`): it follows the video as a message of
/// its own. Other apps get the video alone, as before.
private final class TelegramTitleItem: NSObject, UIActivityItemSource {
    let title: String

    init(title: String) { self.title = title }

    func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { title }

    func activityViewController(_ controller: UIActivityViewController,
                                itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        activityType?.rawValue.hasPrefix("ph.telegra.Telegraph") == true ? title : nil
    }
}

/// The UIView a `VideoShareAnchor` finds its screen from: put behind the button as a background.
private struct VideoShareAnchorView: UIViewRepresentable {
    let anchor: VideoShareAnchor

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.isUserInteractionEnabled = false
        anchor.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        anchor.view = view
    }
}
#endif
