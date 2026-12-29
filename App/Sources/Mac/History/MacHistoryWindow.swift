#if os(macOS)
import SwiftUI
import WaitingPawsCore

/// «История» (C2 «Таблица + прогресс»): progress over the last weeks on top, every training and recording in a
/// sortable table, the selected row in the inspector (video with exit markers, totals, the log for the trainer).
struct MacHistoryWindow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    #if DEBUG
    @Environment(\.dismissWindow) private var dismissWindow
    #endif
    @State private var controller = MacHistoryController()
    /// Where the inspector's left edge is in the window, whether the inspector is on screen, and the window's width:
    /// the search field above the inspector follows that edge, and the buttons before it with it. The edge outlives
    /// the inspector: «История» is a `Window` scene, so this view and its state stay when the window closes, and on
    /// reopening `onGeometryChange` stays silent while the edge is where it was. Cleared, it left the field at its
    /// plain width and the buttons over the inspector until the inspector was resized.
    @State private var inspectorMinX: CGFloat?
    @State private var inspectorShown = false
    @State private var windowWidth: CGFloat = 0
    @FocusState private var searchFocused: Bool

    var body: some View {
        @Bindable var controller = controller
        let rows = controller.visibleRows(model)
        let selected = controller.row(controller.selection, model: model)
        let isEmpty = controller.isEmpty(model)

        NavigationStack {
            content(rows: rows, selected: selected, isEmpty: isEmpty)
                .navigationTitle("History")
                .navigationSubtitle(subtitle)
                .toolbar {
                    if #available(macOS 26, *) {
                        toolbar(selected: selected, isEmpty: isEmpty)
                    } else {
                        legacyToolbar(selected: selected, isEmpty: isEmpty)
                    }
                }
                .inspector(isPresented: Binding(get: { controller.showsInspector && !isEmpty },
                                                set: { controller.showsInspector = $0 })) {
                    Group {
                        if let selected {
                            MacHistoryInspector(row: selected)
                        } else {
                            ContentUnavailableView("Nothing Selected", systemImage: "sidebar.trailing")
                        }
                    }
                    .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).minX }) { inspectorMinX = $0 }
                    .onAppear { inspectorShown = true }
                    .onDisappear { inspectorShown = false }
                    .inspectorColumnWidth(min: 290, ideal: 320, max: 440)
                }
        }
        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).width }) { windowWidth = $0 }
        .environment(controller)
        .frame(minWidth: 920, minHeight: 560)
        .background { shortcuts(selected: selected) }
        .confirmationDialog(deleteTitle, isPresented: Binding(get: { controller.pendingDelete != nil },
                                                              set: { if !$0 { controller.pendingDelete = nil } }),
                            titleVisibility: .visible, presenting: controller.pendingDelete) { pending in
            deleteButtons(pending, rows: rows)
        } message: { pending in
            Text(deleteMessage(pending))
        }
        .confirmationDialog("Delete All History?", isPresented: $controller.confirmDeleteAll, titleVisibility: .visible) {
            Button(deleteAllTitle, role: .destructive) { controller.deleteAll(model) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Logs and videos will be deleted from this Mac. Copies in Photos will remain.")
        }
        .task(id: controller.filesSignature(model)) { await controller.refreshFiles(model) }
        .onChange(of: rows.map(\.id), initial: true) { _, ids in
            // Keep a visible row selected (the first one when the selection vanished or got filtered out);
            // next turn of the run loop, as a table that has just appeared would otherwise reset it.
            DispatchQueue.main.async {
                if controller.selection.map({ !ids.contains($0) }) ?? true { controller.selection = ids.first }
            }
        }
        .onChange(of: controller.showsInspector) {
            if !controller.showsInspector { controller.player.player.pause() }
        }
        // «Открыть» in a note (a recording put back together after a crash): that row, in view.
        .onChange(of: model.historyRequest, initial: true) {
            guard let route = model.historyRequest else { return }
            model.historyRequest = nil
            controller.scope = .all
            DispatchQueue.main.async {
                controller.selection = route
                controller.scrollRequest += 1
            }
        }
        .onAppear {
            #if DEBUG
            // `--demo-history` keeps its sample trainings in memory only: reloading would drop them.
            if CommandLine.arguments.contains("--demo-history") { return }
            #endif
            model.reloadHistory()
        }
        .onDisappear { controller.player.load(nil) }
        #if DEBUG
        .task {
            await MacHistoryDebug.setUp(controller, model: model)
            MacHistoryDebug.reopen(close: dismissWindow, open: openWindow)
        }
        .preferredColorScheme(MacHistoryDebug.colorScheme)
        #endif
    }

    // MARK: Content

    @ViewBuilder
    private func content(rows: [MacHistoryRow], selected: MacHistoryRow?, isEmpty: Bool) -> some View {
        if isEmpty {
            ContentUnavailableView {
                Label("No Trainings Yet", systemImage: "pawprint")
            } actions: {
                Button("Go to Training") { openWindow(id: "main") }
            }
        } else {
            let records = controller.records(model)
            VStack(spacing: 0) {
                // Only recordings so far: no chart, the table alone.
                if !records.isEmpty {
                    MacHistoryProgressPanel(records: records, selected: selected?.record)
                    Divider()
                }
                MacHistoryTable(rows: rows)
                    .overlay { if rows.isEmpty { noRows } }
            }
        }
    }

    @ViewBuilder
    private var noRows: some View {
        if !controller.search.trimmingCharacters(in: .whitespaces).isEmpty {
            ContentUnavailableView.search(text: controller.search)
        } else if controller.scope == .clips {
            ContentUnavailableView("No Recordings Without a Training", systemImage: "film")
        } else {
            ContentUnavailableView("No Trainings Yet|window", systemImage: "pawprint")
        }
    }

    /// "11 тренировок, 3 записи · 5,8 ГБ".
    private var subtitle: String {
        let trainings = controller.records(model).count
        let clips = controller.clips(model).count
        if trainings == 0 && clips == 0 { return "" }
        var parts: [String] = []
        if trainings > 0 || clips == 0 { parts.append(MacHistoryFormat.trainings(trainings)) }
        if clips > 0 { parts.append(MacHistoryFormat.recordings(clips)) }
        let bytes = controller.videos.values.reduce(Int64(0)) { $0 + $1.bytes }
        return parts.joined(separator: ", ") + (bytes > 0 ? " · " + MacHistoryFormat.bytes(bytes) : "")
    }

    // MARK: Toolbar

    @available(macOS 26, *)
    @ToolbarContentBuilder
    private func toolbar(selected: MacHistoryRow?, isEmpty: Bool) -> some ToolbarContent {
        scopeItem(isEmpty: isEmpty)
        logItems(selected: selected)
        ToolbarSpacer(.fixed, placement: .primaryAction)
        deleteItem(selected: selected, isEmpty: isEmpty)
        ToolbarSpacer(.fixed, placement: .primaryAction)
        inspectorItem(isEmpty: isEmpty)
        ToolbarSpacer(.fixed, placement: .primaryAction)
        searchItem
    }

    /// Before macOS 26 the toolbar keeps its items apart by itself.
    @ToolbarContentBuilder
    private func legacyToolbar(selected: MacHistoryRow?, isEmpty: Bool) -> some ToolbarContent {
        scopeItem(isEmpty: isEmpty)
        logItems(selected: selected)
        deleteItem(selected: selected, isEmpty: isEmpty)
        inspectorItem(isEmpty: isEmpty)
        searchItem
    }

    @ToolbarContentBuilder
    private func scopeItem(isEmpty: Bool) -> some ToolbarContent {
        @Bindable var controller = controller
        ToolbarItem(placement: .principal) {
            Picker("Show", selection: $controller.scope) {
                ForEach(MacHistoryController.Scope.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            .disabled(isEmpty)
        }
    }

    @ToolbarContentBuilder
    private func logItems(selected: MacHistoryRow?) -> some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if let selected, let record = selected.record, let text = selected.logText {
                MacShareButton(.text(text, title: record.plan.title, subject: record.plan.title)) {
                    Label("Send Log", systemImage: "square.and.arrow.up")
                }
                .help("Send the log to the trainer")
            } else {
                Button("Send Log", systemImage: "square.and.arrow.up") {}
                    .disabled(true)
                    .help("Send the log to the trainer")
            }
            Button("Show in Finder", systemImage: "folder") {
                if let selected { controller.revealInFinder(selected, model: model) } else { Finder.reveal(model.store.rootDirectory) }
            }
            .help(selected?.video != nil ? "Show the video in Finder" : selected?.record != nil ? "Show Log in Finder" : "Show the history folder in Finder")
        }
    }

    @ToolbarContentBuilder
    private func deleteItem(selected: MacHistoryRow?, isEmpty: Bool) -> some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                if let selected {
                    MacHistoryDeleteItems(row: selected)
                    Divider()
                }
                Button("Delete All…", role: .destructive) { controller.confirmDeleteAll = true }
            } label: {
                Label("Delete", systemImage: "trash")
            } primaryAction: {
                if let selected { controller.confirmDelete(selected) }
            }
            .disabled(isEmpty)
            .help("Delete selected (⌫)")
        }
    }

    @ToolbarContentBuilder
    private func inspectorItem(isEmpty: Bool) -> some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button("Inspector", systemImage: "sidebar.trailing") { controller.showsInspector.toggle() }
                .keyboardShortcut("i", modifiers: [.command, .option])
                .disabled(isEmpty)
                .help(controller.showsInspector ? "Hide inspector (⌥⌘I)" : "Show inspector (⌥⌘I)")
        }
    }

    @ToolbarContentBuilder
    private var searchItem: some ToolbarContent {
        @Bindable var controller = controller
        // Last in the toolbar, so at the window's edge: as wide as the inspector it sits on, which puts the buttons
        // above right before the inspector's edge; with the inspector closed, a plain field next to them.
        ToolbarItem(placement: .primaryAction) {
            MacToolbarSearchField(text: $controller.search, focus: $searchFocused, prompt: "Search")
                .frame(width: searchWidth)
                // Follows the inspector frame by frame as it slides or is resized; an animation of its own would
                // lag behind the toolbar, which places the items at once, and run into the buttons.
                .transaction { $0.animation = nil }
        }
    }

    /// The part of the window the inspector covers right now, less the toolbar's margin at the window's edge and a
    /// gap after the inspector's edge (the field stays inside the inspector); never narrower than a plain field.
    private var searchWidth: CGFloat {
        var covered: CGFloat = 0
        // The first layout passes report the inspector at the window's left: not yet where it will be.
        if inspectorShown, let minX = inspectorMinX, windowWidth > 0, minX >= windowWidth / 2 { covered = windowWidth - minX }
        return max(Self.plainSearchWidth, covered - Self.searchInsets)
    }

    private static let plainSearchWidth: CGFloat = 200
    private static let searchInsets: CGFloat = 16

    /// ⇧⌘C works with the inspector closed too; ⌘F goes to the search field.
    private func shortcuts(selected: MacHistoryRow?) -> some View {
        ZStack {
            Button("Copy Log") { if let selected { controller.copyLog(of: selected) } }
                .keyboardShortcut("c", modifiers: [.command, .shift])
                .disabled(selected?.record == nil)
            Button("Search") {
                searchFocused = true
                MacToolbarSearchField.focus(in: NSApp.keyWindow, prompt: String(localized: "Search"))
            }
            .keyboardShortcut("f", modifiers: .command)
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    // MARK: Delete

    private var deleteTitle: String {
        guard let pending = controller.pendingDelete else { return "" }
        if pending.row.isClip { return String(localized: "Delete Recording?") }
        return pending.onlyLog == true ? String(localized: "Delete Training Log?") : String(localized: "Delete Training?")
    }

    private func deleteMessage(_ pending: MacHistoryController.PendingDelete) -> String {
        let row = pending.row
        let day = MacHistoryFormat.dayMonth(row.date)
        let time = MacFormat.time.string(from: row.date)
        let what = row.isClip
            ? String(localized: "Recording from \(day), \(time).")
            : String(localized: "«\(row.title)», \(day), \(time).")
        if pending.onlyLog == true { return String(localized: "\(what) The video will stay in History as a recording without a training.") }
        return row.video == nil ? what : String(localized: "\(what) Copies in Photos aren’t deleted.")
    }

    @ViewBuilder
    private func deleteButtons(_ pending: MacHistoryController.PendingDelete, rows: [MacHistoryRow]) -> some View {
        let row = pending.row
        if row.isClip {
            Button("Delete Recording", role: .destructive) { controller.delete(row, onlyLog: false, model: model, visible: rows) }
        } else {
            if pending.onlyLog != true {
                Button(row.video == nil ? "Delete Training" : "Delete Training and Video", role: .destructive) {
                    controller.delete(row, onlyLog: false, model: model, visible: rows)
                }
            }
            if pending.onlyLog != false {
                Button(pending.onlyLog == true ? "Delete Log" : "Delete Log Only, Keep Video") {
                    controller.delete(row, onlyLog: true, model: model, visible: rows)
                }
            }
        }
        Button("Cancel", role: .cancel) {}
    }

    private var deleteAllTitle: String {
        let trainings = controller.records(model).count
        let clips = controller.clips(model).count
        // Accusative: «Удалить 1 тренировку».
        let trainingsText = pluralText(trainings, en: ("training", "trainings"), ru: ("тренировку", "тренировки", "тренировок"))
        let clipsText = MacHistoryFormat.recordings(clips)
        switch (trainings, clips) {
        case (_, 0): return String(localized: "Delete \(trainingsText)")
        case (0, _): return String(localized: "Delete \(clipsText)")
        default: return String(localized: "Delete \(trainingsText) and \(clipsText)")
        }
    }
}

/// The toolbar's search field, drawn like the system one (the toolbar gives it the glass capsule). Not `.searchable`:
/// SwiftUI gives that field a fixed width at the window's edge, so it ran over the inspector's edge and could not
/// follow the inspector's width.
struct MacToolbarSearchField: View {
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    var prompt: LocalizedStringKey

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
            TextField(prompt, text: $text)
                .textFieldStyle(.plain)
                .focused(focus)
                // Esc clears, as in the system field.
                .onExitCommand { text = "" }
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .help("Clear")
            }
        }
        .padding(.horizontal, 10)
        .macToolbarField()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(prompt))
    }

    /// ⌘F. `FocusState` does not always reach a text field hosted in the toolbar, so the field is also found in the
    /// window's frame view (the toolbar lives there) and made first responder directly.
    static func focus(in window: NSWindow?, prompt: String) {
        DispatchQueue.main.async {
            guard let window, let frame = window.contentView?.superview else { return }
            func field(in view: NSView) -> NSTextField? {
                if let text = view as? NSTextField, text.isEditable, text.placeholderString == prompt { return text }
                return view.subviews.lazy.compactMap(field(in:)).first
            }
            guard let text = field(in: frame), text.currentEditor() == nil else { return }
            window.makeFirstResponder(text)
        }
    }
}

/// Delete commands for one row (toolbar menu); each asks for confirmation.
struct MacHistoryDeleteItems: View {
    @Environment(MacHistoryController.self) private var controller
    let row: MacHistoryRow

    var body: some View {
        switch row.kind {
        case .training:
            Button(row.video == nil ? "Delete Training…" : "Delete Training and Video…", systemImage: "trash", role: .destructive) {
                controller.confirmDelete(row, onlyLog: false)
            }
            if row.video != nil {
                Button("Delete Log Only, Keep Video…", systemImage: "doc.badge.minus") {
                    controller.confirmDelete(row, onlyLog: true)
                }
            }
        case .clip:
            Button("Delete Recording…", systemImage: "trash", role: .destructive) { controller.confirmDelete(row) }
        }
    }
}
#endif
