import Combine
import Foundation
import WebKit

/// Built-in ad and tracker blocking, as on desktop: EasyList and EasyPrivacy, turned into WebKit
/// content rules (FilterLists.swift) and applied to every tab.
///
/// - The lists are downloaded when the app first starts and refreshed every few days. WebKit keeps
///   the compiled rules, so they work at once on later launches, offline too.
/// - Settings › Privacy turns blocking off everywhere; the dock's menu turns it off for one site
///   (and its subdomains). Both are the same settings as desktop's (`adblock`, `adblockAllow`), so
///   they sync.
@MainActor
final class ContentBlocker: ObservableObject {
    static let shared = ContentBlocker()

    /// Bump when FilterLists changes how it converts, so the rules are rebuilt.
    private static let version = 1
    /// The compiled lists' names in WebKit's store (the address rules take more than one list).
    private var identifiers: [String] {
        get { UserDefaults.standard.stringArray(forKey: "blockingLists") ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: "blockingLists") }
    }
    private static let refreshAfter: TimeInterval = 4 * 24 * 3600

    @Published private(set) var lists: [WKContentRuleList] = []
    @Published private(set) var updating = false
    @Published private(set) var lastError: String?
    @Published private(set) var updated: Date? {
        didSet { UserDefaults.standard.set(updated, forKey: "blockingUpdated") }
    }
    @Published private(set) var ruleCount: Int {
        didSet { UserDefaults.standard.set(ruleCount, forKey: "blockingRules") }
    }

    /// Something changed what should be blocked where (lists, or the settings): tabs apply it again.
    let changed = PassthroughSubject<Void, Never>()
    private var cancellables = Set<AnyCancellable>()
    private var started = false
    /// The rules WebKit kept have been looked up (so we know whether to download).
    private var ready = false

    private init() {
        updated = UserDefaults.standard.object(forKey: "blockingUpdated") as? Date
        ruleCount = UserDefaults.standard.integer(forKey: "blockingRules")
        // A sync from another device can change the settings too.
        SettingsStore.shared.$values
            .map { [$0["adblock"]?.value, $0["adblockAllow"]?.value] }
            .removeDuplicates()
            .dropFirst()
            .sink { [weak self] _ in self?.changed.send() }
            .store(in: &cancellables)
    }

    // MARK: Settings

    var isOn: Bool { SettingsStore.shared.values["adblock"]?.value != "off" }

    func setOn(_ on: Bool) {
        SettingsStore.shared.set("adblock", on ? "on" : "off")
        if on { updateIfNeeded() }
    }

    /// Sites where blocking is off (a site covers its subdomains).
    var allowedSites: [String] {
        SettingsStore.parseHosts(SettingsStore.shared.values["adblockAllow"]?.value ?? "[]") ?? []
    }

    static func siteKey(_ host: String) -> String {
        var h = host.lowercased()
        if h.hasPrefix("www.") { h.removeFirst(4) }
        return h
    }

    func isAllowed(_ host: String?) -> Bool {
        guard let host, !host.isEmpty else { return false }
        let h = Self.siteKey(host)
        return allowedSites.contains { h == $0 || h.hasSuffix("." + $0) }
    }

    /// Turns blocking on or off for a site. Turning it back on also clears a broader entry
    /// (sub.example.com is blocked again even if example.com was allowed).
    func setBlocking(_ block: Bool, for host: String) {
        let h = Self.siteKey(host)
        guard !h.isEmpty else { return }
        var list = allowedSites.filter { $0 != h && !(block && h.hasSuffix("." + $0)) }
        if !block { list.append(h) }
        let enc = JSONEncoder()
        enc.outputFormatting = .withoutEscapingSlashes
        if let data = try? enc.encode(list.sorted()), let s = String(data: data, encoding: .utf8) {
            SettingsStore.shared.set("adblockAllow", s)
        }
    }

    // MARK: Applying

    /// What a tab should use for a page at `url`.
    func rules(for url: URL?) -> [WKContentRuleList] {
        guard isOn, !isAllowed(url?.host) else { return [] }
        return lists
    }

    /// Puts the right rules on a web view for the page it's going to. `applied`: what it has now.
    func apply(to webView: WKWebView, for url: URL?, applied: inout [String]) {
        let want = rules(for: url)
        let ids = want.compactMap { $0.identifier }
        guard applied != ids else { return }
        let controller = webView.configuration.userContentController
        controller.removeAllContentRuleLists()
        for list in want { controller.add(list) }
        applied = ids
    }

    // MARK: Lists

    /// Loads the compiled rules WebKit kept, then refreshes them if they're old (or missing).
    func start() {
        guard !started else { return }
        started = true
        Task {
            let store = WKContentRuleListStore.default()
            var found: [WKContentRuleList] = []
            let ids = identifiers
            if UserDefaults.standard.integer(forKey: "blockingVersion") == Self.version {
                for id in ids {
                    if let list = try? await store?.contentRuleList(forIdentifier: id) { found.append(list) }
                }
            }
            if !ids.isEmpty && found.count == ids.count {
                lists = found
                changed.send()
            }
            ready = true
            updateIfNeeded()
        }
    }

    func updateIfNeeded() {
        guard ready, isOn else { return }
        let stale = updated.map { Date().timeIntervalSince($0) > Self.refreshAfter } ?? true
        if lists.isEmpty || stale { update() }
    }

    /// Downloads the lists, converts and compiles them. Errors leave the current rules in place.
    func update() {
        guard !updating else { return }
        updating = true
        lastError = nil
        Task {
            defer { updating = false }
            do {
                var texts: [String] = []
                for source in FilterLists.sources {
                    var request = URLRequest(url: source, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
                    request.setValue("text/plain", forHTTPHeaderField: "Accept")
                    let (data, response) = try await URLSession.shared.data(for: request)
                    guard (response as? HTTPURLResponse)?.statusCode == 200, let text = String(data: data, encoding: .utf8) else {
                        throw BlockingError("Couldn’t download \(source.lastPathComponent).")
                    }
                    texts.append(text)
                }
                // Converting takes a moment: off the main thread.
                let downloaded = texts
                let converted = await Task.detached(priority: .utility) { () -> ([String?], Int) in
                    let c = FilterLists.convert(downloaded)
                    return ((c.networkLists + [c.cosmetic]).map { FilterLists.json($0) }, c.ruleCount)
                }.value
                let jsons = converted.0.compactMap { $0 }
                guard jsons.count == converted.0.count, !jsons.isEmpty else { throw BlockingError("Couldn’t read the lists.") }
                guard let store = WKContentRuleListStore.default() else { throw BlockingError("Content blocking isn’t available.") }
                // Address lists, then the hiding rules.
                let ids = jsons.indices.map { $0 == jsons.count - 1 ? "eclipse-blocking-hiding" : "eclipse-blocking-\($0 + 1)" }
                var compiled: [WKContentRuleList] = []
                for (id, json) in zip(ids, jsons) {
                    guard let list = try await store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: json) else {
                        throw BlockingError("Couldn’t prepare the rules.")
                    }
                    compiled.append(list)
                }
                // Lists from before that aren't needed now (the lists got shorter, or older names).
                for old in Set(identifiers + ["eclipse-blocking-network"]).subtracting(ids) {
                    try? await store.removeContentRuleList(forIdentifier: old)
                }
                identifiers = ids
                lists = compiled
                ruleCount = converted.1
                updated = Date()
                UserDefaults.standard.set(Self.version, forKey: "blockingVersion")
                changed.send()
            } catch {
                lastError = (error as? BlockingError)?.message ?? error.localizedDescription
            }
        }
    }

    struct BlockingError: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }
}
