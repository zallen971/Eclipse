import SwiftUI
import WebKit
import UniformTypeIdentifiers

// The Settings sheet: search engine, home page, clearing browsing data, sync and About.
// The same settings as the desktop browser's Settings page, and they sync between the two.

enum SearchEngine: String, CaseIterable, Identifiable {
    case google, bing, duckduckgo, brave, ecosia
    var id: String { rawValue }
    var name: String {
        switch self {
        case .google: "Google"
        case .bing: "Bing"
        case .duckduckgo: "DuckDuckGo"
        case .brave: "Brave Search"
        case .ecosia: "Ecosia"
        }
    }
    var searchURL: String {
        switch self {
        case .google: "https://www.google.com/search?q="
        case .bing: "https://www.bing.com/search?q="
        case .duckduckgo: "https://duckduckgo.com/?q="
        case .brave: "https://search.brave.com/search?q="
        case .ecosia: "https://www.ecosia.org/search?q="
        }
    }
}

/// What the start page shows under the search field.
enum StartShows: String, CaseIterable, Identifiable {
    case bookmarks, folder, mostVisited, none
    var id: String { rawValue }
    var name: String {
        switch self {
        case .bookmarks: "Bookmarks"
        case .folder: "A bookmark folder"
        case .mostVisited: "Most visited sites"
        case .none: "Nothing"
        }
    }
}

/// A setting's value and when it last changed (milliseconds since 1970, as on desktop),
/// so sync can tell which change is the newest.
struct SyncedSetting: Codable, Equatable {
    var value: String
    var modified: Double
}

extension Date {
    /// Milliseconds since 1970: how times are written in sync files (JavaScript's Date.now()).
    var ms: Double { (timeIntervalSince1970 * 1000).rounded() }
    init(ms: Double) { self.init(timeIntervalSince1970: ms / 1000) }
}

/// The settings, kept in UserDefaults.
@MainActor
final class SettingsStore: ObservableObject {
    static let shared = SettingsStore()

    @Published private(set) var values: [String: SyncedSetting] = [:]
    /// Called after you change a setting here (not when sync changes one), so sync can send it.
    var onChange: (() -> Void)?
    private let defaultsKey = "settings"

    private init() {
        if let data = UserDefaults.standard.data(forKey: defaultsKey),
           let saved = try? JSONDecoder().decode([String: SyncedSetting].self, from: data) {
            values = saved
        }
    }

    var searchEngine: SearchEngine {
        values["searchEngine"].flatMap { SearchEngine(rawValue: $0.value) } ?? BrowserSettings.defaultSearchEngine
    }
    /// "newtab" for the start page, or a web address.
    var homePage: String {
        if let v = values["homePage"]?.value, Self.isValid("homePage", v) { return v }
        return BrowserSettings.defaultHomePage
    }
    var homeURL: URL? { homePage == "newtab" ? nil : URL(string: homePage) }
    var startShows: StartShows {
        values["startShows"].flatMap { StartShows(rawValue: $0.value) } ?? .bookmarks
    }
    /// The folder the start page shows, when startShows is .folder.
    var startFolder: [String]? { values["startFolder"].flatMap { Self.decodeFolder($0.value) } }

    /// Settings are text, so a folder path is stored as JSON, e.g. ["Work","Projects"], as on desktop.
    static func encodeFolder(_ f: [String]) -> String {
        let enc = JSONEncoder()
        enc.outputFormatting = .withoutEscapingSlashes
        return (try? enc.encode(f)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
    static func decodeFolder(_ s: String) -> [String]? {
        guard let f = try? JSONDecoder().decode([String].self, from: Data(s.utf8)), !f.isEmpty, !f.contains(where: \.isEmpty) else { return nil }
        return f
    }

    /// Sites as JSON, e.g. ["example.com"] (where ad blocking is off), as on desktop.
    static func parseHosts(_ s: String) -> [String]? {
        guard let a = try? JSONDecoder().decode([String].self, from: Data(s.utf8)), a.count <= 5000 else { return nil }
        let ok = a.allSatisfy { h in
            !h.isEmpty && h.count <= 253 && h.allSatisfy { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "." || $0 == "-" }
        }
        return ok ? a : nil
    }

    static func isValid(_ name: String, _ value: String) -> Bool {
        switch name {
        case "searchEngine": return SearchEngine(rawValue: value) != nil
        case "homePage":
            return value == "newtab" || value.range(of: #"^https?://\S+$"#, options: [.regularExpression, .caseInsensitive]) != nil
        case "startShows": return StartShows(rawValue: value) != nil
        case "startFolder": return value.isEmpty || decodeFolder(value) != nil
        case "adblock": return value == "on" || value == "off"
        case "adblockAllow": return parseHosts(value) != nil
        default: return false
        }
    }

    @discardableResult
    func set(_ name: String, _ value: String) -> Bool {
        guard Self.isValid(name, value) else { return false }
        values[name] = SyncedSetting(value: value, modified: Date().ms)
        save()
        onChange?()
        return true
    }

    /// Sync's merged result replaces what's here.
    func replaceAll(_ merged: [String: SyncedSetting]) {
        guard merged != values else { return }
        values = merged
        save()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(values) { UserDefaults.standard.set(data, forKey: defaultsKey) }
    }
}

// MARK: - The sheet

enum SettingsPage: Hashable { case clearData, sync, permissions, blocking }

@MainActor
struct SettingsView: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject var sync: SyncEngine
    @ObservedObject private var blocker = ContentBlocker.shared
    var startAt: SettingsPage?
    @ObservedObject private var settings = SettingsStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var path: [SettingsPage] = []
    @State private var customHome = false
    @State private var homeText = ""
    @State private var homeError = false
    @FocusState private var homeFocused: Bool
    @State private var importing = false
    @State private var importResult: ImportResult?

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                Section("General") {
                    Picker("Search engine", selection: Binding(
                        get: { settings.searchEngine },
                        set: { settings.set("searchEngine", $0.rawValue) }
                    )) {
                        ForEach(SearchEngine.allCases) { Text($0.name).tag($0) }
                    }
                    Picker("Home page", selection: Binding(
                        get: { customHome },
                        set: { custom in
                            customHome = custom
                            if custom { homeFocused = true } else { homeError = false; settings.set("homePage", "newtab") }
                        }
                    )) {
                        Text("Start page").tag(false)
                        Text("A specific page").tag(true)
                    }
                    if customHome {
                        TextField("https://example.com", text: $homeText)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .focused($homeFocused)
                            .onSubmit(saveHome)
                        if homeError {
                            Text("Enter a full web address, starting with https://").font(.footnote).foregroundStyle(.red)
                        }
                    }
                    Picker("Start page shows", selection: Binding(
                        get: { settings.startShows },
                        set: { shows in
                            // Choosing "a folder" for the first time picks the first one.
                            if shows == .folder, settings.startFolder == nil, let first = model.allFolders.first {
                                settings.set("startFolder", SettingsStore.encodeFolder(first))
                            }
                            settings.set("startShows", shows.rawValue)
                        }
                    )) {
                        ForEach(StartShows.allCases) { Text($0.name).tag($0) }
                    }
                    if settings.startShows == .folder {
                        let folders = model.allFolders
                        if folders.isEmpty {
                            Text("You have no bookmark folders yet. Make one by moving a bookmark into a new folder in the library.")
                                .font(.footnote).foregroundStyle(.secondary)
                        } else {
                            Picker("Folder", selection: Binding(
                                get: { settings.startFolder ?? [] },
                                set: { settings.set("startFolder", SettingsStore.encodeFolder($0)) }
                            )) {
                                // The chosen folder is gone (or none chosen yet): say so in the list.
                                if let cur = settings.startFolder, !folders.contains(cur) {
                                    Text("\(cur.joined(separator: " › ")) (empty)").tag(cur)
                                } else if settings.startFolder == nil {
                                    Text("Choose a folder").tag([String]())
                                }
                                ForEach(folders, id: \.self) { Text($0.joined(separator: " › ")).tag($0) }
                            }
                        }
                    }
                }

                Section {
                    Button("Import Bookmarks…") { importing = true }
                        // Here rather than on the whole page, so it doesn't stop Sync's folder picker from opening.
                        .fileImporter(isPresented: $importing, allowedContentTypes: [.html]) { result in
                            guard case .success(let url) = result else { return }
                            importResult = importBookmarks(from: url)
                        }
                } header: {
                    Text("Bookmarks")
                } footer: {
                    Text("Choose a bookmarks file exported from another browser (.html). Folders come along; what was on its bookmarks bar goes to the top level and the start page. Bookmarks you already have are skipped. Bookmarks you import into \(BrowserSettings.appName) on a computer also arrive here through sync.")
                }

                Section {
                    NavigationLink(value: SettingsPage.blocking) {
                        LabeledContent("Ad and Tracker Blocking", value: blocker.isOn ? "On" : "Off")
                    }
                    NavigationLink("Site Permissions", value: SettingsPage.permissions)
                    NavigationLink("Clear Browsing Data", value: SettingsPage.clearData)
                } header: {
                    Text("Privacy")
                } footer: {
                    Text("Ads and trackers are blocked on every site unless you turn it off. When a site asks for your location, camera or microphone, your answer is remembered for that site.")
                }

                Section {
                    NavigationLink(value: SettingsPage.sync) {
                        LabeledContent("Sync", value: sync.isOn ? (sync.error == nil ? "On" : "Not working") : "Off")
                    }
                } header: {
                    Text("Sync")
                } footer: {
                    Text("Keep bookmarks, history and settings the same on your iPhone, iPad and computers.")
                }

                Section("About") {
                    LabeledContent(BrowserSettings.appName, value: "Version \(Self.appVersion)")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .navigationDestination(for: SettingsPage.self) { page in
                switch page {
                case .clearData: ClearDataView(model: model, sync: sync)
                case .sync: SyncView(sync: sync)
                case .permissions: SitePermissionsView(store: .shared)
                case .blocking: BlockingView(blocker: .shared, settings: .shared)
                }
            }
        }
        .alert(importResult?.title ?? "", isPresented: Binding(get: { importResult != nil }, set: { if !$0 { importResult = nil } })) {
            Button("OK") { importResult = nil }
        } message: {
            Text(importResult?.message ?? "")
        }
        .onAppear {
            customHome = settings.homePage != "newtab"
            homeText = customHome ? settings.homePage : ""
            if let startAt { path = [startAt] }
        }
        .onChange(of: homeFocused) { _, focused in if !focused && customHome && !homeText.isEmpty { saveHome() } }
    }

    private func saveHome() {
        var v = homeText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !v.isEmpty, v.range(of: #"^[a-zA-Z]+://"#, options: .regularExpression) == nil { v = "https://" + v }
        homeError = !settings.set("homePage", v)
        if !homeError { homeText = v }
    }

    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
    }

    private func importBookmarks(from url: URL) -> ImportResult {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var data: Data?
        var coordError: NSError?
        // Coordinated, so a file in iCloud Drive is downloaded first.
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordError) { readURL in
            if let size = (try? readURL.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size > 64 * 1024 * 1024 { return }
            data = try? Data(contentsOf: readURL)
        }
        guard let data, let html = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .windowsCP1252) else {
            return ImportResult(title: "Couldn’t Read the File", message: "Make sure it’s a bookmarks file exported from a browser.")
        }
        let items = BookmarkImport.parse(html)
        guard !items.isEmpty else {
            return ImportResult(title: "No Bookmarks Found", message: "Choose a bookmarks file exported from a browser (.html).")
        }
        let (added, moved, skipped) = model.importBookmarks(items)
        let n = { (k: Int) in "\(k.formatted()) bookmark\(k == 1 ? "" : "s")" }
        if added == 0 && moved == 0 {
            return ImportResult(title: "Nothing New", message: "You already have all \(n(skipped)) in that file.")
        }
        var parts: [String] = []
        if added > 0 { parts.append("Imported \(n(added)).") }
        if moved > 0 { parts.append("\(n(moved)) you already had \(moved == 1 ? "was" : "were") put in \(moved == 1 ? "its folder" : "their folders").") }
        if skipped > 0 { parts.append("\(n(skipped)) you already had \(skipped == 1 ? "was" : "were") skipped.") }
        return ImportResult(title: "Bookmarks Imported", message: parts.joined(separator: " "))
    }
}

struct ImportResult {
    let title: String
    let message: String
}

// MARK: - Clear browsing data

enum ClearRange: String, CaseIterable, Identifiable {
    case hour, day, week, month, all
    var id: String { rawValue }
    var name: String {
        switch self {
        case .hour: "Last hour"
        case .day: "Last 24 hours"
        case .week: "Last 7 days"
        case .month: "Last 4 weeks"
        case .all: "All time"
        }
    }
    /// The earliest time that gets cleared.
    func start(before now: Date) -> Date {
        switch self {
        case .hour: now.addingTimeInterval(-3600)
        case .day: now.addingTimeInterval(-86_400)
        case .week: now.addingTimeInterval(-7 * 86_400)
        case .month: now.addingTimeInterval(-28 * 86_400)
        case .all: Date(timeIntervalSince1970: 0)
        }
    }
}

@MainActor
struct ClearDataView: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject var sync: SyncEngine
    @State private var range: ClearRange = .hour
    @State private var history = true
    @State private var cookies = true
    @State private var cache = true
    @State private var downloads = false
    @State private var permissions = false
    @State private var confirming = false
    @State private var working = false
    @State private var done = false

    private var anything: Bool { history || cookies || cache || downloads || permissions }

    var body: some View {
        Form {
            Section {
                Picker("Time range", selection: $range) {
                    ForEach(ClearRange.allCases) { Text($0.name).tag($0) }
                }
            }
            Section {
                toggle($history, "Browsing history", "Pages suggested as you type. Bookmarks are kept.")
                toggle($cookies, "Cookies and site data", "Signs you out of most sites.")
                toggle($cache, "Cached images and files", "Frees up space. Some sites may load more slowly the next time.")
                toggle($downloads, "Downloads list", "Only the list. Downloaded files stay in the Files app.")
                toggle($permissions, "Site permissions", "Sites ask again for your location, camera and microphone. Not limited to the time range.")
            } footer: {
                if history && sync.isOn && sync.stored.kinds.history {
                    Text("History is also cleared on your other synced devices.")
                }
            }
            Section {
                Button(role: .destructive) { confirming = true } label: {
                    HStack {
                        Text("Clear Data")
                        Spacer()
                        if working { ProgressView() } else if done { Image(systemName: "checkmark").foregroundStyle(.secondary) }
                    }
                }
                .disabled(!anything || working)
            } footer: {
                if done { Text("Cleared.") }
            }
        }
        .navigationTitle("Clear Browsing Data")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: [history, cookies, cache, downloads, permissions]) { _, _ in done = false }
        .onChange(of: range) { _, _ in done = false }
        .confirmationDialog("Clear browsing data from \(range == .all ? "all time" : range.name.lowercased())?",
                            isPresented: $confirming, titleVisibility: .visible) {
            Button("Clear Data", role: .destructive) {
                working = true
                Task {
                    await model.clearBrowsingData(range: range, history: history, cookies: cookies, cache: cache, downloads: downloads,
                                                  permissions: permissions)
                    working = false
                    done = true
                }
            }
        }
    }

    private func toggle(_ isOn: Binding<Bool>, _ title: String, _ detail: String) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(detail).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

/// Settings › Privacy › Ad and Tracker Blocking.
@MainActor
struct BlockingView: View {
    @ObservedObject var blocker: ContentBlocker
    @ObservedObject var settings: SettingsStore

    var body: some View {
        let sites = blocker.allowedSites
        Form {
            Section {
                Toggle("Block Ads and Trackers", isOn: Binding(get: { blocker.isOn }, set: { blocker.setOn($0) }))
            } footer: {
                Text("Uses EasyList and EasyPrivacy, the lists \(BrowserSettings.appName) uses on a computer. They’re downloaded when you first turn this on and refreshed every few days. Pages you open yourself are never blocked.")
            }
            if blocker.isOn {
                Section {
                    LabeledContent("Lists", value: status)
                    Button {
                        blocker.update()
                    } label: {
                        HStack {
                            Text("Update Now")
                            Spacer()
                            if blocker.updating { ProgressView() }
                        }
                    }
                    .disabled(blocker.updating)
                } footer: {
                    if let error = blocker.lastError { Text(error) }
                }
                Section {
                    if sites.isEmpty {
                        Text("None").foregroundStyle(.secondary)
                    }
                    ForEach(sites, id: \.self) { site in
                        Text(site)
                            .swipeActions {
                                Button("Block", role: .destructive) { blocker.setBlocking(true, for: site) }
                            }
                    }
                } header: {
                    Text("Blocking Is Off For")
                } footer: {
                    Text("Turn blocking off for a site from the dock’s menu (touch and hold the dock) while you’re on it. Swipe a site here to block on it again. These follow your other devices if Sync is on.")
                }
            }
        }
        .navigationTitle("Ad and Tracker Blocking")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var status: String {
        if blocker.updating { return "Updating…" }
        guard let updated = blocker.updated, !blocker.lists.isEmpty else { return "Not downloaded yet" }
        let rules = blocker.ruleCount.formatted()
        return "\(rules) rules, \(updated.formatted(.relative(presentation: .named)))"
    }
}
