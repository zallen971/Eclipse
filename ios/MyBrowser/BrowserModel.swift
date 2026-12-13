import SwiftUI
import WebKit
import Combine

// ---- Settings you may want to change ----------------------------------------
enum BrowserSettings {
    static let appName = "My Browser"
    static let searchURL = "https://www.google.com/search?q="
}

struct Bookmark: Codable, Identifiable, Hashable {
    var id: String { url.absoluteString }
    let title: String
    let url: URL
}

/// All open tabs plus bookmarks. Owns the logic; the views only display it.
@MainActor
final class BrowserModel: ObservableObject {
    @Published var tabs: [BrowserTab] = []
    @Published var activeID: UUID?
    @Published var bookmarks: [Bookmark] = [] {
        didSet { saveBookmarks() }
    }

    var active: BrowserTab? { tabs.first { $0.id == activeID } }

    private let bookmarksKey = "bookmarks"

    init() {
        if let data = UserDefaults.standard.data(forKey: bookmarksKey),
           let saved = try? JSONDecoder().decode([Bookmark].self, from: data) {
            bookmarks = saved
        }
        newTab()
    }

    // MARK: Tabs

    func newTab(url: URL? = nil) {
        let tab = BrowserTab(url: url, browser: self)
        tabs.append(tab)
        activeID = tab.id
    }

    func switchTo(_ tab: BrowserTab) { activeID = tab.id }

    func close(_ tab: BrowserTab) {
        guard let index = tabs.firstIndex(where: { $0.id == tab.id }) else { return }
        tabs.remove(at: index)
        if tabs.isEmpty {
            newTab()
        } else if activeID == tab.id {
            activeID = tabs[min(index, tabs.count - 1)].id
        }
    }

    // MARK: Navigation

    /// Load what the user typed: a web address, or otherwise a search.
    func navigate(_ text: String) {
        guard let url = Self.url(from: text) else { return }
        if let tab = active { tab.load(url) } else { newTab(url: url) }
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
        return URL(string: BrowserSettings.searchURL + query)
    }

    // MARK: Bookmarks

    func isBookmarked(_ url: URL?) -> Bool {
        guard let url else { return false }
        return bookmarks.contains { $0.url == url }
    }

    func toggleBookmark(for tab: BrowserTab) {
        guard let url = tab.url, ["http", "https"].contains(url.scheme ?? "") else { return }
        if let i = bookmarks.firstIndex(where: { $0.url == url }) {
            bookmarks.remove(at: i)
        } else {
            bookmarks.append(Bookmark(title: tab.title.isEmpty ? (url.host ?? url.absoluteString) : tab.title, url: url))
        }
    }

    private func saveBookmarks() {
        if let data = try? JSONEncoder().encode(bookmarks) {
            UserDefaults.standard.set(data, forKey: bookmarksKey)
        }
    }
}

/// One tab: a WKWebView plus the bits of its state the UI shows.
@MainActor
final class BrowserTab: NSObject, ObservableObject, Identifiable, WKNavigationDelegate, WKUIDelegate {
    let id = UUID()
    let webView: WKWebView
    weak var browser: BrowserModel?

    @Published var title = ""
    @Published var url: URL?
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var isLoading = false
    @Published var progress = 0.0
    @Published var error: String?
    private(set) var failedURL: URL?

    /// True while showing the start page (nothing loaded yet).
    var isStartPage: Bool { url == nil && !isLoading && error == nil }

    init(url: URL?, browser: BrowserModel) {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: config)
        webView.allowsBackForwardNavigationGestures = true // swipe from the edge to go back/forward
        self.browser = browser
        super.init()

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

        if let url { load(url) }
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

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        // Hand tel:, mailto:, App Store links etc. to iOS.
        if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(),
           !["http", "https", "about", "data", "blob", "file"].contains(scheme) {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        error = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.scrollView.refreshControl?.endRefreshing()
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
        failedURL = nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? failedURL
        self.error = nsError.localizedDescription
    }

    // MARK: WKUIDelegate

    /// Links with target=_blank and window.open() open in a new tab.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { browser?.newTab(url: url) }
        return nil
    }
}
