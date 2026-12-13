import SwiftUI
import WebKit

struct ContentView: View {
    @StateObject private var model = BrowserModel()
    @State private var showTabs = false
    @State private var showBookmarks = false

    var body: some View {
        Group {
            if let tab = model.active {
                BrowserScreen(model: model, tab: tab, showTabs: $showTabs, showBookmarks: $showBookmarks)
            }
        }
        .sheet(isPresented: $showTabs) { TabsSheet(model: model) }
        .sheet(isPresented: $showBookmarks) { BookmarksSheet(model: model) }
    }
}

// MARK: - Main screen: address bar, page, toolbar

struct BrowserScreen: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject var tab: BrowserTab
    @Binding var showTabs: Bool
    @Binding var showBookmarks: Bool

    @State private var addressText = ""
    @FocusState private var addressFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            addressBar
            ZStack {
                WebViewContainer(webView: tab.webView)
                if tab.isStartPage { StartPage(model: model) }
                if let error = tab.error {
                    ErrorPage(site: tab.failedURL?.siteName ?? "this page", message: error, retry: tab.reload)
                }
            }
            .ignoresSafeArea(.container, edges: .bottom)
            toolbar
        }
        .onAppear { syncAddress() }
        .onChange(of: tab.url) { syncAddress() }
        .onChange(of: tab.id) { syncAddress() }
    }

    private func syncAddress() {
        if !addressFocused { addressText = tab.url?.absoluteString ?? "" }
    }

    private var addressBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                // While idle the field's text is hidden and the overlay shows just the site, centered.
                TextField(addressFocused ? "Search or enter address" : "", text: $addressText)
                    .foregroundStyle(addressFocused ? Color.primary : Color.clear)
                    .overlay {
                        if !addressFocused {
                            HStack(spacing: 5) {
                                if tab.url?.scheme == "https" {
                                    Image(systemName: "lock.fill").font(.system(size: 10)).foregroundStyle(.secondary)
                                }
                                Text(tab.url?.siteName ?? "Search or enter address")
                                    .fontWeight(tab.url == nil ? .regular : .medium)
                                    .foregroundStyle(tab.url == nil ? .secondary : .primary)
                                    .lineLimit(1)
                            }
                            .allowsHitTesting(false)
                        }
                    }
                    .focused($addressFocused)
                    .keyboardType(.webSearch)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit {
                        model.navigate(addressText)
                        addressFocused = false
                    }
                if addressFocused && !addressText.isEmpty {
                    Button { addressText = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                    }
                } else if tab.url != nil {
                    Button {
                        if tab.isLoading { tab.webView.stopLoading() } else { tab.reload() }
                    } label: {
                        Image(systemName: tab.isLoading ? "xmark" : "arrow.clockwise")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(Color.accentColor, lineWidth: addressFocused ? 1.5 : 0)
            }
            // A thin accent line along the bottom of the pill while the page loads.
            .overlay(alignment: .bottomLeading) {
                if tab.isLoading {
                    GeometryReader { geo in
                        Capsule().fill(Color.accentColor)
                            .frame(width: max(12, geo.size.width * tab.progress), height: 2)
                            .frame(maxHeight: .infinity, alignment: .bottom)
                    }
                    .padding(.horizontal, 10)
                    .animation(.easeOut(duration: 0.2), value: tab.progress)
                }
            }

            if addressFocused {
                Button("Cancel") {
                    addressFocused = false
                    addressText = tab.url?.absoluteString ?? ""
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .animation(.default, value: addressFocused)
    }

    private var toolbar: some View {
        HStack {
            Button { tab.webView.goBack() } label: { Image(systemName: "chevron.backward") }
                .disabled(!tab.canGoBack)
            Spacer()
            Button { tab.webView.goForward() } label: { Image(systemName: "chevron.forward") }
                .disabled(!tab.canGoForward)
            Spacer()
            if let url = tab.url {
                ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
            } else {
                Image(systemName: "square.and.arrow.up").foregroundStyle(.tertiary)
            }
            Spacer()
            Button { showBookmarks = true } label: { Image(systemName: "book") }
            Spacer()
            Button { showTabs = true } label: {
                Image(systemName: "square.on.square")
                    .overlay(Text("\(model.tabs.count)").font(.system(size: 9, weight: .bold)).offset(x: 2, y: 2))
            }
        }
        .font(.title3)
        .padding(.horizontal, 24)
        .padding(.top, 10)
        .padding(.bottom, 6)
        .background(.bar)
    }
}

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

// MARK: - Start page (new tab)

struct StartPage: View {
    @ObservedObject var model: BrowserModel

    var body: some View {
        ScrollView {
            Group {
                if model.bookmarks.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "star").font(.system(size: 20, weight: .light))
                        Text("Bookmark a page from the book menu and it will appear here.")
                            .multilineTextAlignment(.center)
                    }
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: 260)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 80), spacing: 8)], spacing: 24) {
                        ForEach(model.bookmarks) { bookmark in
                            Button { model.navigate(bookmark.url.absoluteString) } label: {
                                FavoriteTile(bookmark: bookmark)
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button("Remove from Favorites", systemImage: "star.slash", role: .destructive) {
                                    model.bookmarks.removeAll { $0.id == bookmark.id }
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.top, 96)
        }
        .background(Color(.systemGroupedBackground))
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
                    .fill(Color(.tertiarySystemFill))
                AsyncImage(url: faviconURL) { phase in
                    Group {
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
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .frame(width: 58, height: 58)
            Text(bookmark.shortTitle)
                .font(.caption)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .foregroundStyle(.primary)
        }
        .frame(maxWidth: 88)
    }

    private var faviconURL: URL? {
        guard let scheme = bookmark.url.scheme, let host = bookmark.url.host else { return nil }
        return URL(string: "\(scheme)://\(host)/favicon.ico")
    }
}

struct ErrorPage: View {
    let site: String
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Can’t reach \(site)").font(.title2.weight(.semibold))
            Text(message).foregroundStyle(.secondary)
            Button("Try again", action: retry)
                .buttonStyle(.borderedProminent)
                .padding(.top, 14)
        }
        .frame(maxWidth: 420, alignment: .leading)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 80)
        .background(Color(.systemGroupedBackground))
    }
}

// MARK: - Display helpers

extension URL {
    /// "https://www.github.com/a/b" -> "github.com"
    var siteName: String {
        if isFileURL { return lastPathComponent }
        guard let host else { return absoluteString }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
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

// MARK: - Tab switcher

struct TabsSheet: View {
    @ObservedObject var model: BrowserModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(model.tabs) { tab in
                    TabRow(tab: tab, isActive: tab.id == model.activeID)
                        .contentShape(Rectangle())
                        .onTapGesture { model.switchTo(tab); dismiss() }
                }
                .onDelete { offsets in
                    offsets.map { model.tabs[$0] }.forEach(model.close)
                }
            }
            .navigationTitle("\(model.tabs.count) Tabs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { model.newTab(); dismiss() } label: { Image(systemName: "plus") }
                }
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
            }
        }
    }
}

struct TabRow: View {
    @ObservedObject var tab: BrowserTab
    let isActive: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(tab.title.isEmpty ? "New Tab" : tab.title).lineLimit(1)
                .fontWeight(isActive ? .semibold : .regular)
            if let host = tab.url?.host {
                Text(host).font(.caption).foregroundStyle(.secondary)
            }
        }
        .listRowBackground(isActive ? Color.accentColor.opacity(0.12) : nil)
    }
}

// MARK: - Bookmarks

struct BookmarksSheet: View {
    @ObservedObject var model: BrowserModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let tab = model.active, tab.url?.scheme?.hasPrefix("http") == true {
                    Section {
                        Button {
                            model.toggleBookmark(for: tab)
                        } label: {
                            model.isBookmarked(tab.url)
                                ? Label("Remove Bookmark for This Page", systemImage: "star.slash")
                                : Label("Add Bookmark", systemImage: "star")
                        }
                    }
                }
                Section("Bookmarks") {
                    if model.bookmarks.isEmpty {
                        Text("No bookmarks yet").foregroundStyle(.secondary)
                    }
                    ForEach(model.bookmarks) { bookmark in
                        Button {
                            model.navigate(bookmark.url.absoluteString)
                            dismiss()
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(bookmark.title).foregroundStyle(.primary).lineLimit(1)
                                Text(bookmark.url.host ?? "").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .onDelete { model.bookmarks.remove(atOffsets: $0) }
                    .onMove { model.bookmarks.move(fromOffsets: $0, toOffset: $1) }
                }
            }
            .navigationTitle("Bookmarks")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { EditButton() }
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
            }
        }
    }
}
