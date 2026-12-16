import SwiftUI

// Panels that open from the dock: suggestions while you type, the tab spread, and the library.

/// A scroll view exactly as tall as its content, up to `maxHeight`.
struct FittedScroll<Content: View>: View {
    let maxHeight: CGFloat
    var minHeight: CGFloat = 0
    @ViewBuilder let content: Content
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        ScrollView {
            content.background(GeometryReader { g in
                Color.clear.preference(key: ContentHeightKey.self, value: g.size.height)
            })
        }
        .scrollBounceBehavior(.basedOnSize)
        .onPreferenceChange(ContentHeightKey.self) { contentHeight = $0 }
        .frame(height: min(max(contentHeight, minHeight, 1), max(maxHeight, minHeight)))
    }
}

private struct ContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// A site's icon (its /favicon.ico), or its first letter if there is none.
struct SiteIcon: View {
    let url: URL
    var size: CGFloat = 16

    var body: some View {
        AsyncImage(url: faviconURL) { phase in
            if let image = phase.image {
                image.resizable().interpolation(.high).scaledToFit()
            } else {
                Text(String(url.siteName.prefix(1)).uppercased())
                    .font(.system(size: size * 0.6, weight: .bold))
                    .foregroundStyle(DockColors.cap)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(DockColors.muted)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size / 4, style: .continuous))
    }

    private var faviconURL: URL? {
        guard let scheme = url.scheme, let host = url.host else { return nil }
        return URL(string: "\(scheme)://\(host)/favicon.ico")
    }
}

struct EmptyPanelState: View {
    let title: String
    let text: String

    var body: some View {
        VStack(spacing: 5) {
            Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(DockColors.ink)
            Text(text).font(.system(size: 13)).foregroundStyle(DockColors.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: 300)
        .padding(.vertical, 34)
        .frame(maxWidth: .infinity)
    }
}

// MARK: - Suggestions as you type

struct SuggestionsPanel: View {
    let query: String
    let suggestions: [Suggestion]
    let maxHeight: CGFloat
    let onPick: (URL) -> Void
    let onSearch: () -> Void

    var body: some View {
        let text = query.trimmingCharacters(in: .whitespaces)
        let isAddress = BrowserModel.looksLikeAddress(text)
        let preselect = suggestions.first?.completes == true
        FittedScroll(maxHeight: maxHeight) {
            VStack(spacing: 0) {
                Button(action: onSearch) {
                    row(icon: AnyView(Image(systemName: isAddress ? "globe" : "magnifyingglass")
                            .font(.system(size: 14)).foregroundStyle(DockColors.muted)),
                        title: Text(isAddress ? text.replacingOccurrences(of: "https://", with: "") : text),
                        detail: isAddress ? "Open" : "Search",
                        selected: !preselect)
                }
                ForEach(Array(suggestions.enumerated()), id: \.element.id) { i, s in
                    Button { onPick(s.url) } label: {
                        row(icon: AnyView(SiteIcon(url: s.url)),
                            title: highlighted(s.title.isEmpty ? s.url.siteName : s.title),
                            detail: s.url.bareString,
                            selected: preselect && i == 0,
                            favorite: s.favorite)
                    }
                }
            }
            .buttonStyle(.plain)
            .padding(6)
        }
    }

    private func row(icon: AnyView, title: Text, detail: String, selected: Bool, favorite: Bool = false) -> some View {
        HStack(spacing: 12) {
            icon.frame(width: 18, height: 18)
            title.font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                .layoutPriority(1)
            Text(detail).font(.system(size: 13)).foregroundStyle(DockColors.muted).lineLimit(1)
            Spacer(minLength: 0)
            if favorite {
                Image(systemName: "star.fill").font(.system(size: 10)).foregroundStyle(DockColors.muted)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .background(selected ? DockColors.hover : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
    }

    /// Bold the parts of the title that match what you typed.
    private func highlighted(_ title: String) -> Text {
        let words = query.lowercased().split(separator: " ").map(String.init)
        var attributed = AttributedString(title)
        let lower = title.lowercased()
        guard lower.count == title.count else { return Text(title) } // rare letters change length when lowercased
        for w in words {
            var search = lower.startIndex
            while let r = lower.range(of: w, range: search..<lower.endIndex) {
                let start = lower.distance(from: lower.startIndex, to: r.lowerBound)
                let a = attributed.index(attributed.startIndex, offsetByCharacters: start)
                let b = attributed.index(a, offsetByCharacters: w.count)
                attributed[a..<b].font = .system(size: 15, weight: .bold)
                search = r.upperBound
            }
        }
        return Text(attributed)
    }
}

// MARK: - Tab spread: every tab as a picture of its page

struct TabSpread: View {
    @ObservedObject var model: BrowserModel
    let maxHeight: CGFloat
    let onDone: () -> Void

    private let columns = [GridItem(.adaptive(minimum: 130, maximum: 180), spacing: 12)]

    var body: some View {
        FittedScroll(maxHeight: maxHeight) {
            LazyVGrid(columns: columns, spacing: 14) {
                ForEach(model.tabs) { tab in
                    TabCard(tab: tab, isActive: tab.id == model.activeID) {
                        model.switchTo(tab)
                        onDone()
                    } onClose: {
                        withAnimation(.snappy) { model.close(tab) }
                    }
                }
                actionCard(model.isPrivate ? "New private tab" : "New tab", systemImage: "plus") {
                    model.newTab()
                    onDone()
                }
                // Private browsing: its own tabs; leaving closes them and forgets what they stored.
                if model.isPrivate {
                    actionCard("Leave private browsing", systemImage: "hand.raised.slash") {
                        withAnimation(.snappy) { model.leavePrivate() }
                    }
                } else {
                    actionCard("Private browsing", systemImage: "hand.raised") {
                        model.enterPrivate()
                        onDone()
                    }
                }
            }
            .padding(12)
        }
    }

    /// A dashed card at the end of the grid: New tab, Private browsing.
    private func actionCard(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(DockColors.muted.opacity(0.4), style: StrokeStyle(lineWidth: 1.2, dash: [4, 4]))
                    .aspectRatio(1.5, contentMode: .fit)
                    .overlay(Image(systemName: systemImage).font(.system(size: 20, weight: .medium)).foregroundStyle(DockColors.muted))
                Text(title).font(.system(size: 12)).foregroundStyle(DockColors.muted)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

struct TabCard: View {
    @ObservedObject var tab: BrowserTab
    let isActive: Bool
    let onOpen: () -> Void
    let onClose: () -> Void
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let color = DockColors.usable(tab.themeColor, dark: colorScheme == .dark)
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 8) {
                ZStack {
                    DockColors.hover
                    if let image = tab.snapshot {
                        Image(uiImage: image).resizable().scaledToFill()
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    } else if let url = tab.url {
                        SiteIcon(url: url, size: 28)
                    } else {
                        Image(systemName: "magnifyingglass").font(.system(size: 20)).foregroundStyle(DockColors.muted)
                    }
                }
                .aspectRatio(1.5, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(isActive ? color : DockColors.hairline, lineWidth: isActive ? 2 : 0.5))
                HStack(spacing: 6) {
                    if let url = tab.url { SiteIcon(url: url, size: 14) }
                    Text(tab.url == nil ? "New tab" : (tab.title.isEmpty ? tab.url!.siteName : tab.title))
                        .font(.system(size: 12, weight: isActive ? .semibold : .regular))
                        .foregroundStyle(isActive ? DockColors.ink : DockColors.muted)
                        .lineLimit(1)
                }
                .padding(.horizontal, 2)
            }
        }
        .buttonStyle(.plain)
        .overlay(alignment: .topTrailing) {
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(DockColors.ink)
                    .frame(width: 24, height: 24)
                    .background(DockColors.cap, in: Circle())
                    .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                    .padding(6)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close \(tab.title.isEmpty ? "tab" : tab.title)")
        }
        .contextMenu {
            Button("Close Tab", systemImage: "xmark", role: .destructive, action: onClose)
        }
    }
}

// MARK: - Library: bookmarks and downloads

struct LibraryPanel: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject var downloads: DownloadStore
    @Binding var selection: LibraryTab
    var focus: FocusState<DockField?>.Binding
    @Binding var previewURL: URL?
    let maxHeight: CGFloat
    let onSettings: () -> Void
    let onClearData: () -> Void
    let onDone: () -> Void
    @State private var search = ""
    @State private var historySearch = ""
    @State private var folder: [String] = []
    @State private var naming: Naming?
    @State private var nameText = ""
    @State private var deleting: [String]?
    @State private var openingAll: [String]?

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                Picker("Library", selection: $selection) {
                    Text("Bookmarks").tag(LibraryTab.bookmarks)
                    Text("History").tag(LibraryTab.history)
                    Text("Downloads").tag(LibraryTab.downloads)
                }
                .pickerStyle(.segmented)
                Button(action: onSettings) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 16, weight: .regular))
                        .frame(width: 36, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(DockColors.ink)
                .accessibilityLabel("Settings")
            }

            switch selection {
            case .bookmarks: bookmarksTab
            case .history: historyTab
            case .downloads: downloadsTab
            }
        }
        .padding(8)
        .alert(namingIsRename ? "Rename Folder" : "New Folder",
               isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }),
               presenting: naming) { current in
            // `presenting`: the buttons get what's being named even if dismissing clears `naming` first.
            TextField("Folder name", text: $nameText)
            Button(namingIsRename ? "Rename" : "Create") { finishNaming(current) }
            Button("Cancel", role: .cancel) { naming = nil }
        } message: { _ in
            Text(namingMessage)
        }
        .confirmationDialog("Delete the folder “\(deleting?.last ?? "")”?",
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { path in
            Button("Delete Folder", role: .destructive) {
                withAnimation { model.deleteFolder(path) }
                deleting = nil
            }
        } message: { _ in
            Text("The bookmarks in it will be removed too.")
        }
    }

    private var namingIsRename: Bool {
        if case .rename? = naming { return true }
        return false
    }
    private var namingMessage: String {
        if case .newFolder(let b, _)? = naming { return "“\(b.title)” will be moved into it." }
        return ""
    }

    // Bookmarks: one folder at a time (a bookmark's folder is a path of names; none: the top level).
    // Searching looks through every folder.

    /// The folder being shown, or the nearest one above it that still exists.
    private var here: [String] {
        var f = folder
        while !f.isEmpty && !model.bookmarks.contains(where: { $0.isIn(f) }) { f.removeLast() }
        return f
    }

    private var shownBookmarks: [Bookmark] {
        let words = search.lowercased().split(separator: " ").map(String.init)
        return model.bookmarks.reversed().filter { b in // newest first
            let hay = (b.title + " " + b.url.absoluteString + " " + b.path.joined(separator: " ")).lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
    }

    struct FolderEntry: Identifiable {
        let name: String
        let count: Int
        var id: String { name }
    }

    /// The folders inside `here` (by name), with how many bookmarks each holds.
    private var subfolders: [FolderEntry] {
        let h = here
        var counts: [String: Int] = [:]
        for b in model.bookmarks where b.path.count > h.count && b.isIn(h) { counts[b.path[h.count], default: 0] += 1 }
        return counts.keys
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            .map { FolderEntry(name: $0, count: counts[$0] ?? 0) }
    }

    @ViewBuilder private var bookmarksTab: some View {
        if model.bookmarks.isEmpty {
            EmptyPanelState(title: "No bookmarks yet", text: "Tap the star in the dock to save the page you’re on, or import bookmarks in Settings.")
        } else {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(DockColors.muted)
                TextField("Search bookmarks", text: $search)
                    .font(.system(size: 15))
                    .focused(focus, equals: .bookmarkSearch)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { if let first = shownBookmarks.first { open(first) } }
                if !search.isEmpty {
                    Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(DockColors.muted) }
                        .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 38)
            .background(DockColors.hover, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            FittedScroll(maxHeight: maxHeight - 110, minHeight: min(200, maxHeight - 110)) {
                if !search.isEmpty {
                    let list = shownBookmarks
                    if list.isEmpty {
                        EmptyPanelState(title: "No matches", text: "No bookmarks match “\(search)”.")
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(list) { b in bookmarkButton(b, showPath: true) }
                        }
                    }
                } else {
                    let h = here
                    LazyVStack(spacing: 0) {
                        if !h.isEmpty { folderHeader(h) }
                        ForEach(subfolders) { f in folderButton(h + [f.name], count: f.count) }
                        ForEach(model.bookmarks.reversed().filter { $0.path == h }) { b in bookmarkButton(b, showPath: false) }
                    }
                    // A large folder asks first (here, not on the panel, which has its own dialog).
                    .confirmationDialog("Open \(openingAll.map { p in model.bookmarks.filter { $0.isIn(p) }.count } ?? 0) tabs?",
                                        isPresented: Binding(get: { openingAll != nil }, set: { if !$0 { openingAll = nil } }),
                                        titleVisibility: .visible, presenting: openingAll) { path in
                        Button("Open Tabs") { openAll(path) }
                    }
                }
            }
            Text("Touch and hold a bookmark or folder for more.")
                .font(.system(size: 11)).foregroundStyle(DockColors.muted)
                .frame(maxWidth: .infinity)
                .padding(.bottom, 2)
        }
    }

    private func folderHeader(_ h: [String]) -> some View {
        Button { withAnimation(.snappy(duration: 0.2)) { folder = Array(h.dropLast()) } } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.backward").font(.system(size: 14, weight: .semibold))
                Text(h.last ?? "").font(.system(size: 15, weight: .semibold)).lineLimit(1)
                if h.count > 1 {
                    Text(h.dropLast().joined(separator: " › ")).font(.system(size: 13)).foregroundStyle(DockColors.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .foregroundStyle(DockColors.ink)
            .padding(.horizontal, 12)
            .frame(height: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(h.count > 1 ? "Back to \(h[h.count - 2])" : "Back to all bookmarks")
    }

    private func folderButton(_ path: [String], count: Int) -> some View {
        Button { withAnimation(.snappy(duration: 0.2)) { folder = path } } label: {
            HStack(spacing: 12) {
                Image(systemName: "folder").font(.system(size: 15)).foregroundStyle(DockColors.muted).frame(width: 20)
                Text(path.last ?? "").font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                Text("\(count)").font(.system(size: 13)).foregroundStyle(DockColors.muted)
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.system(size: 12, weight: .semibold)).foregroundStyle(DockColors.muted)
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(path.last ?? ""), folder, \(count) bookmark\(count == 1 ? "" : "s")")
        .contextMenu {
            Button("Open All (\(count)) in New Tabs", systemImage: "plus.square.on.square") {
                if count > 20 { openingAll = path } else { openAll(path) }
            }
            Button("Rename…", systemImage: "pencil") {
                nameText = path.last ?? ""
                naming = .rename(path)
            }
            Divider()
            Button("Delete Folder…", systemImage: "trash", role: .destructive) { deleting = path }
        }
    }

    private func bookmarkButton(_ b: Bookmark, showPath: Bool) -> some View {
        Button { open(b) } label: { BookmarkRow(bookmark: b, path: showPath ? b.path : []) }
            .buttonStyle(.plain)
            .contextMenu {
                Button("Open in New Tab", systemImage: "plus.square.on.square") { open(b, newTab: true) }
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = b.url }
                ShareLink(item: b.url) { Label("Share", systemImage: "square.and.arrow.up") }
                Menu {
                    Button { model.moveBookmark(b, to: []) } label: {
                        if b.folder == nil { Label("Bookmarks (top level)", systemImage: "checkmark") } else { Text("Bookmarks (top level)") }
                    }
                    ForEach(model.allFolders, id: \.self) { f in
                        Button { model.moveBookmark(b, to: f) } label: {
                            if b.path == f { Label(f.joined(separator: " › "), systemImage: "checkmark") } else { Text(f.joined(separator: " › ")) }
                        }
                    }
                    Divider()
                    Button("New Folder…", systemImage: "folder.badge.plus") {
                        nameText = ""
                        naming = .newFolder(b, parent: here)
                    }
                } label: {
                    Label("Move to", systemImage: "folder")
                }
                Divider()
                Button("Remove Bookmark", systemImage: "star.slash", role: .destructive) {
                    withAnimation { model.removeBookmark(b) }
                }
            }
    }

    // History: pages you've visited, newest first, grouped by day. Searching matches title and address.

    struct HistoryDay: Identifiable {
        let day: Date
        let entries: [HistoryEntry]
        var id: Date { day }
    }

    private var historyDays: [HistoryDay] {
        let words = historySearch.lowercased().split(separator: " ").map(String.init)
        let cal = Calendar.current
        var days: [HistoryDay] = []
        let list = model.history
            .filter { h in
                let hay = (h.title + " " + h.url.absoluteString).lowercased()
                return words.allSatisfy { hay.contains($0) }
            }
            .sorted { $0.last > $1.last }
            .prefix(300)
        for h in list {
            let d = cal.startOfDay(for: h.last)
            if let i = days.indices.last, days[i].day == d {
                days[i] = HistoryDay(day: d, entries: days[i].entries + [h])
            } else {
                days.append(HistoryDay(day: d, entries: [h]))
            }
        }
        return days
    }

    private func dayLabel(_ d: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "Today" }
        if cal.isDateInYesterday(d) { return "Yesterday" }
        let sameYear = cal.component(.year, from: d) == cal.component(.year, from: .now)
        return d.formatted(sameYear ? .dateTime.weekday(.wide).month(.wide).day()
                                    : .dateTime.weekday(.wide).month(.wide).day().year())
    }

    @ViewBuilder private var historyTab: some View {
        if model.isPrivate {
            Label("Pages you visit in private browsing aren’t added to History.", systemImage: "hand.raised.fill")
                .font(.system(size: 12)).foregroundStyle(DockColors.muted)
                .frame(maxWidth: .infinity)
        }
        if model.history.isEmpty {
            EmptyPanelState(title: "No history yet", text: "Pages you visit will be listed here.")
        } else {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(DockColors.muted)
                TextField("Search history", text: $historySearch)
                    .font(.system(size: 15))
                    .focused(focus, equals: .historySearch)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { if let first = historyDays.first?.entries.first { openHistory(first) } }
                if !historySearch.isEmpty {
                    Button { historySearch = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(DockColors.muted) }
                        .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 38)
            .background(DockColors.hover, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            FittedScroll(maxHeight: maxHeight - 140, minHeight: min(200, maxHeight - 140)) {
                let days = historyDays
                if days.isEmpty {
                    EmptyPanelState(title: "No matches", text: "No pages in History match “\(historySearch)”.")
                } else {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(days) { day in
                            Text(dayLabel(day.day))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(DockColors.muted)
                                .padding(.horizontal, 12)
                                .padding(.top, 10)
                                .padding(.bottom, 2)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(day.entries, id: \.url) { h in historyButton(h) }
                        }
                    }
                }
            }
            HStack {
                Text("Touch and hold a page for more.")
                    .font(.system(size: 11)).foregroundStyle(DockColors.muted)
                Spacer(minLength: 8)
                Button("Clear Browsing Data…", action: onClearData)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(DockColors.ink)
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 2)
        }
    }

    private func historyButton(_ h: HistoryEntry) -> some View {
        Button { openHistory(h) } label: { HistoryRow(entry: h) }
            .buttonStyle(.plain)
            .contextMenu {
                Button("Open in New Tab", systemImage: "plus.square.on.square") { openHistory(h, newTab: true) }
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = h.url }
                ShareLink(item: h.url) { Label("Share", systemImage: "square.and.arrow.up") }
                Divider()
                Button("Remove from History", systemImage: "trash", role: .destructive) {
                    withAnimation { model.removeFromHistory(h) }
                }
            }
    }

    private func openHistory(_ h: HistoryEntry, newTab: Bool = false) {
        focus.wrappedValue = nil
        model.open(h.url, inNewTab: newTab)
        onDone()
    }

    private func openAll(_ path: [String]) {
        for b in model.bookmarks where b.isIn(path) { model.open(b.url, inNewTab: true) }
        onDone()
    }

    /// Naming a folder: a new one to move a bookmark into, or renaming one.
    enum Naming {
        case newFolder(Bookmark, parent: [String])
        case rename([String])
    }

    private func finishNaming(_ current: Naming) {
        let name = String(nameText.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)) // as renameFolder keeps it
        defer { naming = nil }
        guard !name.isEmpty else { return }
        switch current {
        case .newFolder(let b, let parent):
            model.moveBookmark(b, to: parent + [name])
        case .rename(let path):
            // Still showing the renamed folder (or one inside it)? Follow it.
            if folder.count >= path.count && Array(folder.prefix(path.count)) == path {
                folder = Array(path.dropLast()) + [name] + Array(folder.dropFirst(path.count))
            }
            model.renameFolder(path, to: name)
        }
    }

    private func open(_ b: Bookmark, newTab: Bool = false) {
        focus.wrappedValue = nil
        model.open(b.url, inNewTab: newTab)
        onDone()
    }

    // Downloads

    @ViewBuilder private var downloadsTab: some View {
        if downloads.items.isEmpty {
            EmptyPanelState(title: "No downloads yet",
                            text: "Files you download are saved in the Files app, under On My iPhone › Eclipse › Downloads.")
        } else {
            FittedScroll(maxHeight: maxHeight - 100, minHeight: min(200, maxHeight - 100)) {
                LazyVStack(spacing: 0) {
                    ForEach(downloads.items) { item in
                        DownloadRow(item: item, downloads: downloads, previewURL: $previewURL)
                    }
                }
            }
            HStack {
                Button("Show in Files") { openInFiles(DownloadStore.folder) }
                Spacer()
                if downloads.items.contains(where: { $0.state != .downloading }) {
                    Button("Clear list") { withAnimation { downloads.clearFinished() } }
                }
            }
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(DockColors.muted)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
        }
    }
}

/// Opens the Files app at a folder (or file) in this app's Documents.
func openInFiles(_ url: URL) {
    if let filesURL = URL(string: "shareddocuments://" + url.path) {
        UIApplication.shared.open(filesURL, options: [:], completionHandler: nil)
    }
}

struct BookmarkRow: View {
    let bookmark: Bookmark
    /// Shown after the address while searching: the folder it's in.
    var path: [String] = []

    var body: some View {
        HStack(spacing: 12) {
            SiteIcon(url: bookmark.url)
            Text(bookmark.title).font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                .layoutPriority(1)
            Text(path.isEmpty ? bookmark.url.bareString : "\(bookmark.url.bareString) · \(path.joined(separator: " › "))")
                .font(.system(size: 13)).foregroundStyle(DockColors.muted).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .contentShape(Rectangle())
    }
}

struct HistoryRow: View {
    let entry: HistoryEntry

    var body: some View {
        HStack(spacing: 12) {
            SiteIcon(url: entry.url)
            Text(entry.title.isEmpty ? entry.url.bareString : entry.title)
                .font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                .layoutPriority(1)
            Text(entry.url.bareString)
                .font(.system(size: 13)).foregroundStyle(DockColors.muted).lineLimit(1)
            Spacer(minLength: 4)
            Text(entry.last.formatted(date: .omitted, time: .shortened))
                .font(.system(size: 12)).foregroundStyle(DockColors.muted).monospacedDigit()
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .contentShape(Rectangle())
    }
}

struct DownloadRow: View {
    @ObservedObject var item: DownloadItem
    let downloads: DownloadStore
    @Binding var previewURL: URL?

    var body: some View {
        HStack(spacing: 12) {
            FileGlyph(name: item.name)
            VStack(alignment: .leading, spacing: 5) {
                Text(item.name).font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                if item.state == .downloading {
                    ProgressView(value: item.total > 0 ? item.fraction : nil)
                        .progressViewStyle(.linear)
                        .tint(DockColors.ink)
                }
                Text(detail).font(.system(size: 12)).foregroundStyle(DockColors.muted)
            }
            Spacer(minLength: 0)
            if item.state == .downloading {
                Button { item.cancel() } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(DockColors.ink)
                        .frame(width: 32, height: 32).contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Cancel \(item.name)")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .onTapGesture { if item.state == .finished { previewURL = item.fileURL } }
        .contextMenu {
            if item.state == .finished, let url = item.fileURL {
                Button("Open", systemImage: "eye") { previewURL = url }
                ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                Button("Show in Files", systemImage: "folder") { openInFiles(url) }
                Divider()
                Button("Delete File", systemImage: "trash", role: .destructive) { withAnimation { downloads.delete(item) } }
            } else if item.state == .downloading {
                Button("Cancel Download", systemImage: "xmark", role: .destructive) { item.cancel() }
            }
        }
    }

    private var detail: String {
        let f = ByteCountFormatter()
        switch item.state {
        case .downloading:
            return item.total > 0
                ? "\(f.string(fromByteCount: item.received)) of \(f.string(fromByteCount: item.total))"
                : f.string(fromByteCount: item.received)
        case .finished: return f.string(fromByteCount: max(item.received, item.total))
        case .cancelled: return "Cancelled"
        case .failed: return "Failed"
        }
    }
}

/// A page with a folded corner and the file's extension.
struct FileGlyph: View {
    let name: String

    var body: some View {
        let ext = name.contains(".") ? String((name as NSString).pathExtension.prefix(4)).uppercased() : ""
        ZStack(alignment: .bottom) {
            Image(systemName: "doc").font(.system(size: 26, weight: .ultraLight)).foregroundStyle(DockColors.muted)
            Text(ext).font(.system(size: 7, weight: .bold)).foregroundStyle(DockColors.muted).padding(.bottom, 5)
        }
        .frame(width: 28, height: 32)
    }
}
