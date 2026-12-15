import SwiftUI
import WebKit
import Combine

// ---- Settings you may want to change ----------------------------------------
enum BrowserSettings {
    static let appName = "Eclipse"
    // Defaults; each can be changed in Settings.
    static let defaultSearchEngine: SearchEngine = .google
    static let defaultHomePage = "newtab" // "newtab" (the start page) or a web address
}

struct Bookmark: Codable, Identifiable, Hashable {
    var id: String { url.absoluteString }
    var title: String
    let url: URL
    /// When it was added and last changed, in milliseconds since 1970 (for sync).
    var added: Double?
    var modified: Double?
    /// The folder it's in, as a path of names, e.g. ["Work", "Projects"]. None: the top level.
    var folder: [String]?

    var path: [String] { folder ?? [] }
    func isIn(_ p: [String]) -> Bool { path.count >= p.count && Array(path.prefix(p.count)) == p }
}

/// A page you visited. Kept on this device only (Application Support/history.json).
struct HistoryEntry: Codable, Hashable {
    let url: URL
    var title: String
    var visits: Int
    var last: Date
}

/// What to show under the address while you type.
struct Suggestion: Identifiable, Hashable {
    var id: String { url.absoluteString }
    let url: URL
    let title: String
    let favorite: Bool
    /// The address starts with what you typed (e.g. "git" -> github.com), so Go opens it.
    let completes: Bool
}

/// A tab as saved between launches: where it was, and its back/forward list (WebKit's own data).
struct SavedTab: Codable {
    var url: URL?
    var title: String
    var state: Data?
}

struct SavedTabs: Codable {
    var tabs: [SavedTab]
    var active: Int
}

/// All open tabs, bookmarks, history and downloads. Owns the logic; the views only display it.
@MainActor
final class BrowserModel: ObservableObject {
    @Published var tabs: [BrowserTab] = [] {
        didSet { saveTabsSoon() }
    }
    @Published var activeID: UUID? {
        didSet {
            active?.restoreIfNeeded() // a tab from the last launch loads when you first go to it
            saveTabsSoon()
        }
    }
    @Published var bookmarks: [Bookmark] = [] {
        didSet { saveBookmarks() }
    }
    @Published private(set) var history: [HistoryEntry] = []

    /// The dock is awake (the full capsule) rather than resting as a line. Scrolling down a page
    /// lets it rest; scrolling up, tapping the line or opening a page wakes it.
    @Published var dockAwake = true

    let downloads = DownloadStore()
    let sync = SyncEngine()

    /// Private browsing: its own tabs, with a website data store that's kept only in memory, no
    /// history, and its own site-permission answers. Leaving it closes those tabs and forgets them.
    @Published private(set) var isPrivate = false
    private var savedTabs: [BrowserTab] = []
    private var savedActiveID: UUID?
    private(set) var privateDataStore: WKWebsiteDataStore?
    private(set) var privatePermissions = SitePermissionStore(persisted: false)

    var active: BrowserTab? { tabs.first { $0.id == activeID } }

    private let bookmarksKey = "bookmarks"
    private let historyLimit = 5000
    private var historySave: DispatchWorkItem?
    private var tabsSave: DispatchWorkItem?
    private var scrollTravel: CGFloat = 0

    init() {
        if let data = UserDefaults.standard.data(forKey: bookmarksKey),
           let saved = try? JSONDecoder().decode([Bookmark].self, from: data) {
            bookmarks = saved
        }
        if let data = try? Data(contentsOf: Self.historyFile),
           let saved = try? JSONDecoder().decode([HistoryEntry].self, from: data) {
            history = saved
        }
        // Sync needs to know when each bookmark was added; bookmarks saved before sync lack it.
        if bookmarks.contains(where: { $0.added == nil || $0.modified == nil }) {
            let now = Date().ms
            let count = bookmarks.count
            bookmarks = bookmarks.enumerated().map { i, b in
                var b = b
                b.added = b.added ?? now - Double(count - i)
                b.modified = b.modified ?? b.added
                return b
            }
            saveBookmarks() // didSet doesn't run inside init; save now so the times stay fixed
        }
        sync.model = self
        SettingsStore.shared.onChange = { [weak self] in self?.sync.syncSoon() }
        ContentBlocker.shared.start() // ad and tracker blocking: the rules WebKit kept, refreshed if old
        restoreTabs()
        if tabs.isEmpty { newTab() }
    }

    // MARK: Saved tabs

    /// Your tabs are saved as you go and come back when the app is opened again. Only the tab you
    /// were on loads at once; the others load when you go to them. Private tabs are never saved.
    private static var tabsFile: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("tabs.json")
    }

    private func restoreTabs() {
        guard let data = try? Data(contentsOf: Self.tabsFile),
              let saved = try? JSONDecoder().decode(SavedTabs.self, from: data), !saved.tabs.isEmpty else { return }
        let restored = saved.tabs.prefix(Self.savedTabsLimit).map { BrowserTab(restoring: $0, browser: self) }
        tabs = Array(restored)
        activeID = tabs[min(max(saved.active, 0), tabs.count - 1)].id
    }

    private static let savedTabsLimit = 200

    /// Saves a second after the last change (and at once when the app goes to the background).
    func saveTabsSoon() {
        tabsSave?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.saveTabs() }
        tabsSave = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: work)
    }

    func saveTabs() {
        tabsSave?.cancel()
        tabsSave = nil
        // In private browsing, your own tabs are the ones set aside.
        let list = isPrivate ? savedTabs : tabs
        let current = isPrivate ? savedActiveID : activeID
        let saved = SavedTabs(tabs: list.prefix(Self.savedTabsLimit).map { $0.saved },
                              active: list.firstIndex(where: { $0.id == current }) ?? 0)
        guard let data = try? JSONEncoder().encode(saved) else { return }
        let file = Self.tabsFile
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    // MARK: Tabs

    /// Opens a tab: at `url`, or else at the home page (the start page unless Settings says otherwise).
    func newTab(url: URL? = nil) {
        active?.captureSnapshot()
        let tab = BrowserTab(url: url ?? SettingsStore.shared.homeURL, browser: self, isPrivate: isPrivate)
        tabs.append(tab)
        activeID = tab.id
        dockAwake = true
    }

    func switchTo(_ tab: BrowserTab) {
        guard tab.id != activeID else { return }
        active?.captureSnapshot()
        activeID = tab.id
        dockAwake = true
    }

    /// Swipe sideways on the capsule: the next or previous tab.
    func cycleTab(_ step: Int) {
        guard tabs.count > 1, let i = tabs.firstIndex(where: { $0.id == activeID }) else { return }
        switchTo(tabs[(i + step + tabs.count) % tabs.count])
    }

    func close(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tabs.remove(at: index)
        tab.closed()
        if tabs.isEmpty {
            newTab()
        } else if activeID == tab.id {
            activeID = tabs[min(index, tabs.count - 1)].id
        }
    }

    // MARK: Private browsing

    func enterPrivate() {
        guard !isPrivate else { return }
        active?.captureSnapshot()
        savedTabs = tabs
        savedActiveID = activeID
        privateDataStore = .nonPersistent()
        privatePermissions = SitePermissionStore(persisted: false)
        isPrivate = true
        tabs = []
        newTab()
    }

    /// Closes the private tabs; what they stored (cookies, site data, answers) is gone with them.
    func leavePrivate() {
        guard isPrivate else { return }
        for tab in tabs { tab.closed() }
        isPrivate = false
        tabs = savedTabs
        activeID = savedTabs.contains(where: { $0.id == savedActiveID }) ? savedActiveID : savedTabs.first?.id
        savedTabs = []
        privateDataStore = nil
        privatePermissions = SitePermissionStore(persisted: false)
        if tabs.isEmpty { newTab() }
        dockAwake = true
    }

    func permissions(private isPrivate: Bool) -> SitePermissionStore {
        isPrivate ? privatePermissions : .shared
    }

    // MARK: Navigation

    /// Load what the user typed: a web address, or otherwise a search.
    func navigate(_ text: String) {
        guard let url = Self.url(from: text) else { return }
        open(url)
    }

    func open(_ url: URL, inNewTab: Bool = false) {
        if inNewTab || active == nil { newTab(url: url) } else { active?.load(url) }
        dockAwake = true
    }

    static func url(from input: String) -> URL? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if text.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*://"#, options: .regularExpression) != nil {
            return URL(string: text)
        }
        let looksLikeHost = !text.contains(" ") && (
            text.range(of: #"^localhost(:\d+)?(/|$)"#, options: [.regularExpression, .caseInsensitive]) != nil ||
            text.range(of: #"^\d{1,3}(\.\d{1,3}){3}(:\d+)?(/|$)"#, options: .regularExpression) != nil ||
            text.range(of: #"^[^\s/]+\.[a-zA-Z]{2,}(:\d+)?(/.*)?$"#, options: .regularExpression) != nil
        )
        if looksLikeHost {
            let scheme = (text.hasPrefix("localhost") || text.first?.isNumber == true) ? "http://" : "https://"
            return URL(string: scheme + text)
        }
        let query = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? text
        return URL(string: SettingsStore.shared.searchEngine.searchURL + query)
    }

    /// True if the text would be opened as an address rather than searched for.
    static func looksLikeAddress(_ text: String) -> Bool {
        guard let url = url(from: text) else { return false }
        return !url.absoluteString.hasPrefix(SettingsStore.shared.searchEngine.searchURL)
    }

    // MARK: The dock

    /// Called as the page scrolls. Rest the dock when reading down; wake it when scrolling back up.
    func pageScrolled(by delta: CGFloat) {
        if (delta > 0) != (scrollTravel > 0) { scrollTravel = 0 }
        scrollTravel += delta
        if scrollTravel > 28, dockAwake {
            withAnimation(.snappy(duration: 0.3)) { dockAwake = false }
        } else if scrollTravel < -28, !dockAwake {
            withAnimation(.snappy(duration: 0.3)) { dockAwake = true }
        }
    }

    func wakeDock() {
        withAnimation(.snappy(duration: 0.3)) { dockAwake = true }
    }

    // MARK: Bookmarks

    func isBookmarked(_ url: URL?) -> Bool {
        guard let url else { return false }
        return bookmarks.contains { $0.url == url }
    }

    func toggleBookmark(for tab: BrowserTab) {
        guard let url = tab.url, ["http", "https"].contains(url.scheme ?? "") else { return }
        if let i = bookmarks.firstIndex(where: { $0.url == url }) {
            removeBookmark(bookmarks[i])
        } else {
            let now = Date().ms
            bookmarks.append(Bookmark(title: tab.title.isEmpty ? (url.host ?? url.absoluteString) : tab.title, url: url,
                                      added: now, modified: now))
            sync.bookmarkAdded(url.absoluteString)
        }
    }

    func removeBookmark(_ bookmark: Bookmark) {
        bookmarks.removeAll { $0.id == bookmark.id }
        sync.bookmarkRemoved(bookmark.url.absoluteString) // so sync removes it on your other devices too
    }

    /// Adds imported bookmarks that aren't already here, in order, in their folders. One you already
    /// have at the top level is put in the folder it's in there (that tidies up an import made before
    /// folders were kept); one you've already put in a folder is left alone.
    func importBookmarks(_ items: [BookmarkImport.Item]) -> (added: Int, moved: Int, skipped: Int) {
        var index: [String: Int] = [:]
        for (i, b) in bookmarks.enumerated() { index[b.url.absoluteString] = i }
        var seen = Set<String>()
        var next = bookmarks
        let now = Date().ms
        var added = 0, moved = 0
        for item in items {
            let key = item.url.absoluteString
            guard seen.insert(key).inserted else { continue }
            let folder = SyncMerge.cleanFolder(item.folder)
            if let i = index[key] {
                if folder != nil && next[i].folder == nil {
                    next[i].folder = folder
                    next[i].modified = now
                    moved += 1
                }
                continue
            }
            let title = item.title.isEmpty ? (item.url.host ?? key) : String(item.title.prefix(1000))
            var addedAt = now
            if let a = item.added, a > 0, a <= now { addedAt = a }
            index[key] = next.count
            next.append(Bookmark(title: title, url: item.url, added: addedAt, modified: now, folder: folder))
            added += 1
        }
        if added > 0 || moved > 0 {
            bookmarks = next
            sync.bookmarksImported(seen) // an import brings back anything removed earlier, on your other devices too
        }
        return (added, moved, seen.count - added - moved)
    }

    // MARK: Bookmark folders
    // A folder exists while something is in it.

    /// What the start page shows: the top-level bookmarks.
    var topLevelBookmarks: [Bookmark] { bookmarks.filter { $0.folder == nil } }

    /// Every folder, by name (e.g. ["News"], ["News", "Local"]).
    var allFolders: [[String]] {
        var seen = Set<[String]>()
        for b in bookmarks where !b.path.isEmpty {
            for i in 1...b.path.count { seen.insert(Array(b.path.prefix(i))) }
        }
        return seen.sorted { $0.joined(separator: " › ").localizedStandardCompare($1.joined(separator: " › ")) == .orderedAscending }
    }

    func moveBookmark(_ b: Bookmark, to path: [String]) {
        guard let i = bookmarks.firstIndex(where: { $0.id == b.id }) else { return }
        let folder = SyncMerge.cleanFolder(path)
        guard bookmarks[i].folder != folder else { return }
        bookmarks[i].folder = folder
        bookmarks[i].modified = Date().ms
        sync.syncSoon()
    }

    func renameFolder(_ path: [String], to name: String) {
        let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        guard !path.isEmpty, !name.isEmpty, name != path.last else { return }
        let now = Date().ms
        var next = bookmarks
        for i in next.indices where next[i].isIn(path) {
            next[i].folder = SyncMerge.cleanFolder(Array(path.dropLast()) + [name] + Array(next[i].path.dropFirst(path.count)))
            next[i].modified = now
        }
        bookmarks = next
        // The start page shows this folder (or one inside it)? Follow the new name.
        if let start = SettingsStore.shared.startFolder, start.count >= path.count, Array(start.prefix(path.count)) == path {
            SettingsStore.shared.set("startFolder", SettingsStore.encodeFolder(Array(path.dropLast()) + [name] + Array(start.dropFirst(path.count))))
        }
        sync.syncSoon()
    }

    func deleteFolder(_ path: [String]) {
        let gone = Set(bookmarks.filter { $0.isIn(path) }.map(\.url.absoluteString))
        guard !path.isEmpty, !gone.isEmpty else { return }
        bookmarks.removeAll { gone.contains($0.url.absoluteString) }
        sync.bookmarksRemoved(gone) // so sync removes them on your other devices too
    }

    /// Sync's merged bookmarks replace these (only if something changed).
    func applySynced(bookmarks merged: [SyncBookmark]) {
        let next = merged.compactMap { b in
            URL(string: b.url).map { Bookmark(title: b.title, url: $0, added: b.added, modified: b.modified, folder: b.folder) }
        }
        if next != bookmarks { bookmarks = next }
    }

    private func saveBookmarks() {
        if let data = try? JSONEncoder().encode(bookmarks) {
            UserDefaults.standard.set(data, forKey: bookmarksKey)
        }
    }

    // MARK: History and suggestions

    private static var historyFile: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("history.json")
    }

    func recordVisit(_ url: URL, title: String) {
        guard ["http", "https"].contains(url.scheme ?? "") else { return }
        var entry = HistoryEntry(url: url, title: "", visits: 0, last: Date())
        if let i = history.firstIndex(where: { $0.url == url }) { entry = history.remove(at: i) }
        entry.visits += 1
        entry.last = Date()
        if !title.isEmpty { entry.title = title }
        history.insert(entry, at: 0)
        if history.count > historyLimit { history.removeLast(history.count - historyLimit) }
        saveHistorySoon()
    }

    /// History › Remove: that page, here and (with sync) on your other devices.
    func removeFromHistory(_ entry: HistoryEntry) {
        history.removeAll { $0.url == entry.url }
        saveHistorySoon()
        sync.historyEntryRemoved(url: entry.url.absoluteString, last: entry.last)
    }

    func updateTitle(_ url: URL, title: String) {
        guard !title.isEmpty, let i = history.firstIndex(where: { $0.url == url }) else { return }
        history[i].title = title
        saveHistorySoon()
    }

    /// Sync's merged history replaces this device's (only if something changed).
    func applySynced(history merged: [SyncHistory]) {
        let next = merged.compactMap { h in
            URL(string: h.url).map { HistoryEntry(url: $0, title: h.title, visits: h.visits, last: Date(ms: h.last)) }
        }
        guard next != history else { return }
        history = next
        saveHistorySoon()
    }

    /// Settings › Clear Browsing Data. Unlike the desktop app, iOS can clear cookies, site
    /// data and the cache for just the chosen time range too.
    func clearBrowsingData(range: ClearRange, history clearHistory: Bool, cookies: Bool, cache: Bool, downloads clearDownloads: Bool,
                           permissions clearPermissions: Bool = false) async {
        let now = Date()
        let from = range.start(before: now)
        if clearHistory {
            history.removeAll { $0.last >= from }
            saveHistorySoon()
            sync.historyCleared(from: from, to: now) // and on your other synced devices
        }
        var types = Set<String>()
        if cookies {
            types.formUnion([WKWebsiteDataTypeCookies, WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeSessionStorage,
                             WKWebsiteDataTypeIndexedDBDatabases, WKWebsiteDataTypeWebSQLDatabases,
                             WKWebsiteDataTypeServiceWorkerRegistrations, WKWebsiteDataTypeFileSystem])
        }
        if cache {
            types.formUnion([WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache])
        }
        if !types.isEmpty {
            await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: from)
        }
        if clearDownloads { downloads.clearFinished(since: from) }
        if clearPermissions { SitePermissionStore.shared.clear() }
    }

    private func saveHistorySoon() {
        historySave?.cancel()
        let snapshot = history
        let work = DispatchWorkItem {
            let file = Self.historyFile
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            if let data = try? JSONEncoder().encode(snapshot) { try? data.write(to: file, options: .atomic) }
        }
        historySave = work
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1, execute: work)
    }

    /// Past pages and favorites that match every typed word, ranked by how often and how
    /// recently you visited them (the same ranking as the desktop browser).
    func suggest(_ query: String) -> [Suggestion] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !text.isEmpty else { return [] }
        let terms = text.split(separator: " ").map(String.init)
        var pool: [URL: (title: String, visits: Int, last: Date?, favorite: Bool)] = [:]
        for h in history { pool[h.url] = (h.title, h.visits, h.last, false) }
        for b in bookmarks {
            let e = pool[b.url]
            pool[b.url] = (e?.title.isEmpty == false ? e!.title : b.title, e?.visits ?? 0, e?.last, true)
        }
        let now = Date()
        var scored: [(score: Double, s: Suggestion)] = []
        for (url, e) in pool {
            let bare = url.bareString.lowercased()
            let title = e.title.lowercased()
            guard terms.allSatisfy({ bare.contains($0) || title.contains($0) }) else { continue }
            var score = log2(2 + Double(e.visits)) * 2 + (e.favorite ? 4 : 0)
            if let last = e.last { score += max(0, 4 - log2(1 + now.timeIntervalSince(last) / 86_400)) }
            let host = bare.split(separator: "/").first.map(String.init) ?? bare
            if bare.hasPrefix(text) { score += 10 } else if host.contains(text) { score += 4 }
            if title.hasPrefix(text) { score += 3 }
            score -= Double(bare.count) / 60 // prefer home pages over deep links
            let completes = !text.contains(" ") && text.count >= 2 && bare.hasPrefix(text)
            scored.append((score, Suggestion(url: url, title: e.title, favorite: e.favorite, completes: completes)))
        }
        return scored.sorted { $0.score > $1.score }.prefix(6).map(\.s)
    }
}

/// One tab: a WKWebView plus the bits of its state the UI shows.
@MainActor
final class BrowserTab: NSObject, ObservableObject, Identifiable, WKNavigationDelegate, WKUIDelegate {
    let id = UUID()
    let webView: WKWebView
    weak var browser: BrowserModel?
    /// A private tab: nothing it does is kept (see BrowserModel.enterPrivate).
    let isPrivate: Bool
    /// Questions from this page (location, camera, …) waiting for your answer; the first is shown.
    @Published var permissionAsks: [PermissionAsk] = []
    private let geolocation: GeolocationBridge

    @Published var title = ""
    @Published var url: URL?
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var isLoading = false
    @Published var progress = 0.0
    @Published var error: String?
    @Published var themeColor: UIColor?
    /// The page's own background color (what WebKit shows past the page's edges).
    @Published var pageColor: UIColor?
    /// A picture of the page, for the tab spread.
    @Published var snapshot: UIImage?
    private(set) var failedURL: URL?

    private var cancellables = Set<AnyCancellable>()
    private var lastOffsetY: CGFloat = 0
    /// A tab from the last launch that hasn't loaded yet (it loads when you go to it).
    private var pending: SavedTab?
    /// Coming back to a saved page isn't a new visit.
    private var restoredURL: URL?
    /// The blocking rules on this tab now (ContentBlocker).
    private var appliedRules: [String] = []

    /// True while showing the start page (nothing loaded yet).
    var isStartPage: Bool { url == nil && !isLoading && error == nil }

    convenience init(restoring saved: SavedTab, browser: BrowserModel) {
        self.init(url: nil, browser: browser, restoring: saved)
    }

    init(url: URL?, browser: BrowserModel, isPrivate: Bool = false, restoring: SavedTab? = nil) {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        if isPrivate { config.websiteDataStore = browser.privateDataStore ?? .nonPersistent() }
        // Location goes through Eclipse, which remembers your answer per site (SitePermissions.swift).
        let geolocation = GeolocationBridge()
        config.userContentController.add(geolocation, name: GeolocationBridge.handlerName)
        config.userContentController.addUserScript(WKUserScript(source: GeolocationBridge.script,
                                                                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView = WKWebView(frame: .zero, configuration: config)
        self.geolocation = geolocation
        self.isPrivate = isPrivate
        webView.allowsBackForwardNavigationGestures = true // swipe from the edge to go back/forward
        webView.isFindInteractionEnabled = true            // find on page (iOS's own find bar)
        self.browser = browser
        super.init()
        geolocation.tab = self

        webView.navigationDelegate = self
        webView.uiDelegate = self

        // Pull down to refresh.
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self] _ in self?.reload() }, for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        // Mirror the web view's state into @Published properties for SwiftUI.
        webView.publisher(for: \.title).map { $0 ?? "" }.assign(to: &$title)
        webView.publisher(for: \.url).assign(to: &$url)
        webView.publisher(for: \.canGoBack).assign(to: &$canGoBack)
        webView.publisher(for: \.canGoForward).assign(to: &$canGoForward)
        webView.publisher(for: \.isLoading).assign(to: &$isLoading)
        webView.publisher(for: \.estimatedProgress).assign(to: &$progress)
        webView.publisher(for: \.themeColor).assign(to: &$themeColor)
        webView.publisher(for: \.underPageBackgroundColor).map { color -> UIColor? in color }.assign(to: &$pageColor)

        // History: remember each page, and its title once it arrives.
        webView.publisher(for: \.url)
            .compactMap { $0 }
            .removeDuplicates()
            .sink { [weak self] url in
                guard let self else { return }
                self.snapshot = nil // the old picture no longer matches
                if !self.isPrivate { self.browser?.saveTabsSoon() }
                if url == self.restoredURL { self.restoredURL = nil; return }
                if !self.isPrivate { self.browser?.recordVisit(url, title: self.webView.title ?? "") }
            }
            .store(in: &cancellables)
        webView.publisher(for: \.title)
            .sink { [weak self] title in
                guard let self, !self.isPrivate, let url = self.webView.url else { return }
                self.browser?.updateTitle(url, title: title ?? "")
            }
            .store(in: &cancellables)

        // Ad and tracker blocking: the rules for the page, and again when the lists or settings change.
        applyBlocking(for: url ?? restoring?.url)
        ContentBlocker.shared.changed
            .sink { [weak self] in
                guard let self else { return }
                self.applyBlocking(for: self.webView.url ?? self.url)
            }
            .store(in: &cancellables)

        // Scrolling down a page lets the dock rest; scrolling up wakes it.
        webView.scrollView.publisher(for: \.contentOffset)
            .sink { [weak self] offset in self?.scrolled(to: offset.y) }
            .store(in: &cancellables)

        if let restoring {
            // Shown in the tab spread and the address until it loads.
            pending = restoring
            restoredURL = restoring.url
            self.url = restoring.url
            self.title = restoring.title
        } else if let url {
            load(url)
        }
    }

    private func applyBlocking(for url: URL?) {
        ContentBlocker.shared.apply(to: webView, for: url, applied: &appliedRules)
    }

    /// Turns blocking on or off for this tab's site, and reloads so it takes effect.
    func setBlocking(_ block: Bool) {
        guard let host = webView.url?.host else { return }
        ContentBlocker.shared.setBlocking(block, for: host) // tabs re-apply via `changed`
        applyBlocking(for: webView.url)
        webView.reload()
    }

    /// A tab from the last launch: load it now, with its back/forward list.
    func restoreIfNeeded() {
        guard let saved = pending else { return }
        pending = nil
        if let state = saved.state { webView.interactionState = state }
        if webView.url == nil, let url = saved.url { load(url) } // no saved list, or WebKit didn't take it
    }

    /// What's saved for this tab between launches.
    var saved: SavedTab {
        if let pending { return pending }
        let url = webView.url ?? (error != nil ? failedURL : nil)
        return SavedTab(url: url, title: webView.title ?? title, state: url == nil ? nil : webView.interactionState as? Data)
    }

    func load(_ url: URL) {
        error = nil
        failedURL = url
        webView.load(URLRequest(url: url))
    }

    func reload() {
        if error != nil, let failedURL {
            load(failedURL)
        } else {
            webView.reload()
        }
    }

    /// The tab was closed: stop what it's doing, and its questions get a no.
    func closed() {
        dropPermissionAsks()
        geolocation.reset()
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: GeolocationBridge.handlerName)
    }

    // MARK: Site permissions

    var permissionStore: SitePermissionStore { browser?.permissions(private: isPrivate) ?? .shared }

    /// Answers at once if you've answered this site before; otherwise asks (an alert on this tab).
    func askPermission(origin: String, kinds: [PermissionKind], reply: @escaping (Bool) -> Void) {
        let answers = kinds.map { permissionStore.answer(origin, $0) }
        if answers.contains(false) { reply(false); return }
        if answers.allSatisfy({ $0 == true }) { reply(true); return }
        if let i = permissionAsks.firstIndex(where: { $0.origin == origin && $0.kinds == kinds }) {
            // The same question again (e.g. a second location call): one answer for both.
            let earlier = permissionAsks[i]
            permissionAsks[i] = PermissionAsk(origin: origin, kinds: kinds) { earlier.reply($0); reply($0) }
            return
        }
        permissionAsks.append(PermissionAsk(origin: origin, kinds: kinds, reply: reply))
    }

    func answerPermission(_ ask: PermissionAsk, allow: Bool) {
        permissionAsks.removeAll { $0.id == ask.id }
        for kind in ask.kinds { permissionStore.set(ask.origin, kind, allow) }
        ask.reply(allow)
        // Others waiting may have their answer now.
        let waiting = permissionAsks
        permissionAsks = []
        for a in waiting { askPermission(origin: a.origin, kinds: a.kinds, reply: a.reply) }
    }

    private func dropPermissionAsks() {
        let waiting = permissionAsks
        permissionAsks = []
        for a in waiting { a.reply(false) }
    }

    func showFind() {
        webView.findInteraction?.presentFindNavigator(showingReplace: false)
    }

    private func scrolled(to y: CGFloat) {
        let delta = y - lastOffsetY
        lastOffsetY = y
        let scroll = webView.scrollView
        // Only the person's own scrolling counts (not page loads or anchor jumps),
        // and not the rubber-band bounce at the top or bottom.
        guard scroll.isTracking || scroll.isDecelerating else { return }
        let top = -scroll.adjustedContentInset.top
        let bottom = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
        guard y > top, y < bottom else { return }
        browser?.pageScrolled(by: delta)
    }

    /// Take a small picture of the page for the tab spread (only works while it's on screen).
    func captureSnapshot() {
        guard url != nil, webView.window != nil, webView.bounds.width > 0 else { return }
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = 320
        webView.takeSnapshot(with: config) { [weak self] image, _ in
            if let image { self?.snapshot = image }
        }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        // Hand tel:, mailto:, App Store links etc. to iOS.
        if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(),
           !["http", "https", "about", "data", "blob", "file"].contains(scheme) {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            return .cancel
        }
        if navigationAction.shouldPerformDownload { return .download }
        // A new page: the blocking rules for its site (off where you've turned blocking off).
        if navigationAction.targetFrame?.isMainFrame == true { applyBlocking(for: navigationAction.request.url) }
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        // Files the web view can't show (zip, dmg, …) or that the site marks as attachments are downloaded.
        let disposition = (navigationResponse.response as? HTTPURLResponse)?
            .value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        if navigationResponse.isForMainFrame && (!navigationResponse.canShowMIMEType || disposition.hasPrefix("attachment")) {
            return .download
        }
        return .allow
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        browser?.downloads.track(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        browser?.downloads.track(download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        error = nil
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        // A new page: the old one's questions and location calls are over.
        dropPermissionAsks()
        geolocation.reset()
        if browser?.activeID == id { browser?.wakeDock() } // show where you are
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.scrollView.refreshControl?.endRefreshing()
        pageColor = webView.underPageBackgroundColor
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.captureSnapshot() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showError(error)
    }

    private func showError(_ error: Error) {
        webView.scrollView.refreshControl?.endRefreshing()
        let nsError = error as NSError
        if nsError.code == NSURLErrorCancelled { return } // user stopped or navigated elsewhere
        // "Frame load interrupted" is what WebKit reports when a navigation turned into a download.
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 { return }
        failedURL = nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? failedURL
        self.error = nsError.localizedDescription
    }

    // MARK: WKUIDelegate

    /// Camera and microphone: your answer for this site, or ask.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let kinds: [PermissionKind]
        switch type {
        case .camera: kinds = [.camera]
        case .microphone: kinds = [.microphone]
        case .cameraAndMicrophone: kinds = [.camera, .microphone]
        @unknown default: kinds = [.camera, .microphone]
        }
        askPermission(origin: origin.originString, kinds: kinds) { decisionHandler($0 ? .grant : .deny) }
    }

    /// Links with target=_blank and window.open() open in a new tab.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { browser?.newTab(url: url) }
        return nil
    }
}

extension URL {
    /// "https://www.github.com/a/b" -> "github.com"
    var siteName: String {
        if isFileURL { return lastPathComponent }
        guard let host else { return absoluteString }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// "https://www.github.com/a/" -> "github.com/a"
    var bareString: String {
        var s = absoluteString
        for prefix in ["https://www.", "http://www.", "https://", "http://"] where s.lowercased().hasPrefix(prefix) {
            s = String(s.dropFirst(prefix.count))
            break
        }
        if s.hasSuffix("/") { s.removeLast() }
        return s
    }
}
