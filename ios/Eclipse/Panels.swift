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
                Button {
                    model.newTab()
                    onDone()
                } label: {
                    VStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(DockColors.muted.opacity(0.4), style: StrokeStyle(lineWidth: 1.2, dash: [4, 4]))
                            .aspectRatio(1.5, contentMode: .fit)
                            .overlay(Image(systemName: "plus").font(.system(size: 20, weight: .medium)).foregroundStyle(DockColors.muted))
                        Text("New tab").font(.system(size: 12)).foregroundStyle(DockColors.muted)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("New tab")
            }
            .padding(12)
        }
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
    let onDone: () -> Void
    @State private var search = ""

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                Picker("Library", selection: $selection) {
                    Text("Bookmarks").tag(LibraryTab.bookmarks)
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
            case .downloads: downloadsTab
            }
        }
        .padding(8)
    }

    // Bookmarks

    private var shownBookmarks: [Bookmark] {
        let words = search.lowercased().split(separator: " ").map(String.init)
        return model.bookmarks.reversed().filter { b in // newest first
            let hay = (b.title + " " + b.url.absoluteString).lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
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

            let list = shownBookmarks
            FittedScroll(maxHeight: maxHeight - 110, minHeight: min(200, maxHeight - 110)) {
                if list.isEmpty {
                    EmptyPanelState(title: "No matches", text: "No bookmarks match “\(search)”.")
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(list) { b in
                            Button { open(b) } label: { BookmarkRow(bookmark: b) }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    Button("Open in New Tab", systemImage: "plus.square.on.square") { open(b, newTab: true) }
                                    Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = b.url }
                                    ShareLink(item: b.url) { Label("Share", systemImage: "square.and.arrow.up") }
                                    Divider()
                                    Button("Remove Bookmark", systemImage: "star.slash", role: .destructive) {
                                        withAnimation { model.removeBookmark(b) }
                                    }
                                }
                        }
                    }
                }
            }
            Text("Touch and hold a bookmark for more.")
                .font(.system(size: 11)).foregroundStyle(DockColors.muted)
                .frame(maxWidth: .infinity)
                .padding(.bottom, 2)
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

    var body: some View {
        HStack(spacing: 12) {
            SiteIcon(url: bookmark.url)
            Text(bookmark.title).font(.system(size: 15, weight: .medium)).foregroundStyle(DockColors.ink).lineLimit(1)
                .layoutPriority(1)
            Text(bookmark.url.bareString).font(.system(size: 13)).foregroundStyle(DockColors.muted).lineLimit(1)
            Spacer(minLength: 0)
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
