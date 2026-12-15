import SwiftUI
import WebKit

// MARK: - Hosts the active tab's WKWebView

struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> UIView { UIView() }

    func updateUIView(_ container: UIView, context: Context) {
        guard container.subviews.first !== webView else { return }
        container.subviews.forEach { $0.removeFromSuperview() }
        webView.frame = container.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(webView)
    }
}

// MARK: - Start page (new tab): favorites under the centered search capsule

struct StartPage: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject private var settings = SettingsStore.shared
    /// Where the favorites begin: just below the capsule in the middle of the screen.
    let topInset: CGFloat
    @State private var width: CGFloat = 0

    /// On wide screens, an even number of columns, so on a folding iPhone the fold falls between tiles,
    /// not through one. Narrow phones keep 3 columns rather than drop to 2.
    private var columns: [GridItem] {
        let room = min(max(width - 48, 0), 560)            // the grid's width: 24pt margins, at most 560
        var count = max(2, Int((room + 8) / 88))            // tiles at least 80pt wide, 8pt apart
        if count > 3 && count % 2 == 1 { count -= 1 }
        return Array(repeating: GridItem(.flexible(), spacing: 8), count: count)
    }

    /// What you chose in Settings: the top-level bookmarks, one folder, your most visited sites
    /// (one per site), or nothing. At most 24; the rest are in the library.
    private var content: (items: [Bookmark], empty: String?) {
        switch settings.startShows {
        case .none:
            return ([], nil)
        case .mostVisited:
            var best: [String: HistoryEntry] = [:]
            for h in model.history {
                guard let host = h.url.host else { continue }
                if let cur = best[host], cur.visits >= h.visits { continue }
                best[host] = h
            }
            let items = best.values
                .sorted { $0.visits != $1.visits ? $0.visits > $1.visits : $0.last > $1.last }
                .prefix(12)
                .map { Bookmark(title: $0.title, url: $0.url) }
            return (Array(items), "The sites you visit most will appear here.")
        case .folder:
            guard let f = settings.startFolder else { return ([], "Choose a bookmark folder for this page in Settings.") }
            return (model.bookmarks.filter { $0.path == f }, "The folder “\(f.joined(separator: " › "))” is empty. Choose another in Settings.")
        case .bookmarks:
            return (model.topLevelBookmarks, model.bookmarks.isEmpty
                    ? "Bookmark a page with the star in the dock and it will appear here."
                    : "Your bookmarks are in folders, in the library. Bookmark a page with the star and it will appear here.")
        }
    }

    var body: some View {
        let shown = content
        let items = shown.items
        let areBookmarks = settings.startShows == .bookmarks || settings.startShows == .folder
        ScrollView {
            VStack(spacing: 24) {
            if model.isPrivate {
                VStack(spacing: 6) {
                    Label("Private Browsing", systemImage: "hand.raised.fill")
                        .font(.headline)
                        .foregroundStyle(DockColors.ink)
                    Text("Pages aren’t added to History, and cookies and site data are forgotten when you leave private browsing.")
                        .font(.footnote)
                        .foregroundStyle(DockColors.muted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 300)
                }
            }
            Group {
                if items.isEmpty {
                    if let empty = shown.empty {
                        Text(empty)
                            .font(.callout)
                            .foregroundStyle(DockColors.muted)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 260)
                    }
                } else {
                    LazyVGrid(columns: columns, spacing: 24) {
                        ForEach(Array(items.prefix(24))) { bookmark in
                            Button { model.open(bookmark.url) } label: {
                                FavoriteTile(bookmark: bookmark)
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button("Open in New Tab", systemImage: "plus.square.on.square") {
                                    model.open(bookmark.url, inNewTab: true)
                                }
                                if areBookmarks {
                                    Button("Remove from Favorites", systemImage: "star.slash", role: .destructive) {
                                        model.removeBookmark(bookmark)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            }
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.top, topInset)
            .padding(.bottom, 40)
        }
        .scrollDismissesKeyboard(.immediately)
        .background(DockColors.window)
        .background(GeometryReader { g in
            Color.clear
                .onAppear { width = g.size.width }
                .onChange(of: g.size.width) { _, w in width = w }
        })
    }
}

/// A site icon on a soft tile, with the site's first letter as a fallback.
struct FavoriteTile: View {
    let bookmark: Bookmark
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(DockColors.hover)
                AsyncImage(url: faviconURL) { phase in
                    if let image = phase.image {
                        image.resizable().interpolation(.high).scaledToFit()
                            .frame(width: 26, height: 26)
                            .padding(colorScheme == .dark ? 4 : 0)
                            // Many icons are dark; give them a light plate in dark mode.
                            .background(colorScheme == .dark ? Color.white.opacity(0.92) : .clear,
                                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    } else {
                        Text(String(bookmark.url.siteName.prefix(1)).uppercased())
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(DockColors.muted)
                    }
                }
            }
            .frame(width: 58, height: 58)
            Text(bookmark.shortTitle)
                .font(.caption)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .foregroundStyle(DockColors.ink)
        }
        .frame(maxWidth: 88)
    }

    private var faviconURL: URL? {
        guard let scheme = bookmark.url.scheme, let host = bookmark.url.host else { return nil }
        return URL(string: "\(scheme)://\(host)/favicon.ico")
    }
}

// MARK: - Error page

struct ErrorPage: View {
    let site: String
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Can’t reach \(site)").font(.title2.weight(.semibold)).foregroundStyle(DockColors.ink)
            Text(message).foregroundStyle(DockColors.muted)
            Button(action: retry) {
                Text("Try again")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(DockColors.window)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .background(DockColors.ink, in: Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 14)
        }
        .frame(maxWidth: 420, alignment: .leading)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 80)
        .background(DockColors.window)
    }
}

extension Bookmark {
    /// "GitHub - electron/electron: Build…" -> "GitHub"
    var shortTitle: String {
        var first = title
        for separator in [" - ", " – ", " — ", " | ", " · ", ": "] {
            if let range = first.range(of: separator) { first = String(first[..<range.lowerBound]) }
        }
        first = first.trimmingCharacters(in: .whitespaces)
        return (!first.isEmpty && first.count <= 40) ? first : url.siteName
    }
}
