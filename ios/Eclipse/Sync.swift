import SwiftUI
import CryptoKit
import CommonCrypto
import Security
import UniformTypeIdentifiers

// Sync through a folder that a cloud service keeps the same on your devices (iCloud Drive,
// OneDrive, Dropbox, Google Drive). There is no server. Each device writes its own encrypted
// file into the folder and reads everyone else's, so two devices never edit the same file.
//
// This is the same format as the desktop browser (desktop/sync.js). Keep them in step:
//   <folder>/Eclipse Sync/key.json          salt and settings for turning the passphrase into the key
//   <folder>/Eclipse Sync/<device id>.sync  one per device: base64(nonce | ciphertext | tag)
// AES-256-GCM, with the key from PBKDF2-HMAC-SHA256. Times are milliseconds since 1970.

enum SyncFormat {
    static let folderName = "Eclipse Sync"
    static let version = 1
    static let iterations = 600_000
    static let checkText = "my-browser-sync"
    static let tombstoneDays = 90.0
    static let historyLimit = 2000
}

struct SyncBookmark: Codable, Equatable {
    var url: String
    var title: String
    var added: Double
    var modified: Double
    /// The folder it's in, as a path of names, e.g. ["Work", "Projects"]. None: the top level.
    var folder: [String]?
}
struct SyncDeletion: Codable, Equatable { var url: String; var deleted: Double }
struct SyncHistory: Codable, Equatable { var url: String; var title: String; var visits: Int; var last: Double }
/// A clear with a url removes only that page (History › Remove): from and to are both its last visit,
/// so an older version, which doesn't know url, clears just that moment. `at`: when it was removed.
struct SyncClear: Codable, Hashable {
    var from: Double
    var to: Double
    var url: String? = nil
    var at: Double? = nil
}
struct SyncDevice: Codable, Equatable { var id: String; var name: String; var platform: String }
struct SyncKinds: Codable, Equatable { var bookmarks = true; var history = true; var settings = true }

/// What one device's file holds.
struct SyncSnapshot: Codable {
    var v: Int
    var device: SyncDevice
    var updated: Double
    var bookmarks: [SyncBookmark]
    var bookmarkDeletions: [SyncDeletion]
    var history: [SyncHistory]
    var historyClears: [SyncClear]
    var settings: [String: SyncedSetting]
}

// Read other devices' files leniently, as desktop/sync.js does: a missing list counts as
// empty, and a setting this version doesn't understand is skipped rather than failing the file.
extension SyncSnapshot {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        v = try c.decode(Int.self, forKey: .v)
        device = try c.decode(SyncDevice.self, forKey: .device)
        updated = (try? c.decodeIfPresent(Double.self, forKey: .updated)) ?? 0
        bookmarks = (try? c.decodeIfPresent([SyncBookmark].self, forKey: .bookmarks)) ?? []
        bookmarkDeletions = (try? c.decodeIfPresent([SyncDeletion].self, forKey: .bookmarkDeletions)) ?? []
        history = (try? c.decodeIfPresent([SyncHistory].self, forKey: .history)) ?? []
        historyClears = (try? c.decodeIfPresent([SyncClear].self, forKey: .historyClears)) ?? []
        let raw = (try? c.decodeIfPresent([String: LenientSetting].self, forKey: .settings)) ?? [:]
        settings = raw.compactMapValues(\.setting)
    }
}

private struct LenientSetting: Decodable {
    let setting: SyncedSetting?
    private enum Keys: String, CodingKey { case value, modified }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        if let value = try? c.decode(String.self, forKey: .value), let modified = try? c.decode(Double.self, forKey: .modified) {
            setting = SyncedSetting(value: value, modified: modified)
        } else {
            setting = nil
        }
    }
}

/// This device's data, in sync's terms.
struct SyncData {
    var bookmarks: [SyncBookmark]
    var bookmarkDeletions: [SyncDeletion]
    var history: [SyncHistory]
    var historyClears: [SyncClear]
    var settings: [String: SyncedSetting]
}

struct SyncKeyFile: Codable { var v: Int; var kdf: String; var iterations: Int; var salt: String; var check: String }

enum SyncError: LocalizedError {
    case unreadable, noKey, folderMissing, notSetUp, newerVersion
    var errorDescription: String? {
        switch self {
        case .unreadable: "The sync data couldn’t be read."
        case .noKey: "This device’s sync key is missing. Turn sync off and on again."
        case .folderMissing: "Can’t find the sync folder. Is the cloud drive available?"
        case .notSetUp: "There’s no sync set up in this folder."
        case .newerVersion: "This folder has sync data from a newer version of the browser. Update the browser, or choose another folder."
        }
    }
}

// MARK: - Merging (the same rules as desktop/sync.js, so every device settles on the same result)

enum SyncMerge {
    /// JavaScript compares strings by UTF-16 code units; do the same so ties break the same way.
    static func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
    static func isWeb(_ url: String) -> Bool { url.hasPrefix("http:") || url.hasPrefix("https:") }
    /// Up to 20 non-empty names; an empty path (the top level) is nil. As cleanFolder in desktop/sync.js.
    static func cleanFolder(_ f: [String]?) -> [String]? {
        let names = (f ?? []).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)) }.filter { !$0.isEmpty }
        return names.isEmpty ? nil : Array(names.prefix(20))
    }
    static func tieKey(_ b: SyncBookmark) -> String { b.title + "\u{0}" + (b.folder ?? []).joined(separator: "\u{1f}") }

    static func bookmarks(_ lists: [[SyncBookmark]], _ deletionLists: [[SyncDeletion]], now: Double) -> ([SyncBookmark], [SyncDeletion]) {
        var deletions: [String: Double] = [:]
        for d in deletionLists.joined() where !d.url.isEmpty && d.deleted > (deletions[d.url] ?? 0) {
            deletions[d.url] = d.deleted
        }
        var best: [String: SyncBookmark] = [:]
        for b in lists.joined() where isWeb(b.url) {
            var next = b
            if next.title.isEmpty { next.title = b.url }
            next.folder = cleanFolder(b.folder)
            guard let cur = best[b.url] else { best[b.url] = next; continue }
            // The newest edit wins (ties: the larger title, then folder); the earliest added time is kept.
            let added = min(cur.added, next.added)
            if next.modified > cur.modified || (next.modified == cur.modified && less(tieKey(cur), tieKey(next))) {
                next.added = added
                best[b.url] = next
            } else {
                best[b.url]?.added = added
            }
        }
        let kept = best.values
            .filter { b in !(deletions[b.url].map { $0 >= b.modified } ?? false) }
            .sorted { $0.added != $1.added ? $0.added < $1.added : less($0.url, $1.url) }
        let keptURLs = Set(kept.map(\.url))
        let cutoff = now - SyncFormat.tombstoneDays * 86_400_000
        let remembered = deletions
            .filter { $0.value >= cutoff && !keptURLs.contains($0.key) }
            .map { SyncDeletion(url: $0.key, deleted: $0.value) }
            .sorted { less($0.url, $1.url) }
        return (kept, remembered)
    }

    static func clears(_ lists: [[SyncClear]], now: Double) -> [SyncClear] {
        let cutoff = now - SyncFormat.tombstoneDays * 86_400_000
        var seen = Set<SyncClear>()
        return lists.joined()
            .filter { ($0.at ?? $0.to) >= cutoff && $0.to >= $0.from }
            .filter { seen.insert($0).inserted }
            .sorted { $0.to < $1.to }
    }

    static func isCleared(_ h: SyncHistory, _ clears: [SyncClear]) -> Bool {
        clears.contains { h.last >= $0.from && h.last <= $0.to && ($0.url == nil || $0.url == h.url) }
    }

    static func history(_ lists: [[SyncHistory]], clears: [SyncClear], limit: Int) -> [SyncHistory] {
        var best: [String: SyncHistory] = [:]
        for h in lists.joined() where isWeb(h.url) {
            guard var cur = best[h.url] else { best[h.url] = h; continue }
            if h.last > cur.last {
                cur.last = h.last
                if !h.title.isEmpty { cur.title = h.title }
            }
            // Each device's count already includes what it merged, so take the largest, not the sum.
            cur.visits = max(cur.visits, h.visits)
            best[h.url] = cur
        }
        return Array(best.values.filter { !isCleared($0, clears) }.sorted { $0.last > $1.last }.prefix(limit))
    }

    static func settings(_ maps: [[String: SyncedSetting]]) -> [String: SyncedSetting] {
        var out: [String: SyncedSetting] = [:]
        for m in maps {
            for (name, s) in m where out[name] == nil || s.modified > out[name]!.modified { out[name] = s }
        }
        return out
    }

    static func merge(_ local: SyncData, _ snapshots: [SyncSnapshot], kinds: SyncKinds, now: Double) -> SyncData {
        var out = local
        if kinds.bookmarks {
            (out.bookmarks, out.bookmarkDeletions) = bookmarks(
                [local.bookmarks] + snapshots.map(\.bookmarks),
                [local.bookmarkDeletions] + snapshots.map(\.bookmarkDeletions), now: now)
        }
        if kinds.history {
            out.historyClears = clears([local.historyClears] + snapshots.map(\.historyClears), now: now)
            out.history = history([local.history] + snapshots.map(\.history), clears: out.historyClears,
                                  limit: max(local.history.count, SyncFormat.historyLimit))
        }
        if kinds.settings { out.settings = settings([local.settings] + snapshots.map(\.settings)) }
        return out
    }
}

// MARK: - Encryption

enum SyncCrypto {
    static func deriveKey(_ passphrase: String, salt: Data, iterations: Int) -> SymmetricKey? {
        let password = Array(passphrase.precomposedStringWithCanonicalMapping.utf8).map { CChar(bitPattern: $0) }
        let saltBytes = [UInt8](salt)
        var derived = [UInt8](repeating: 0, count: 32)
        let status = CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2), password, password.count, saltBytes, saltBytes.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(iterations), &derived, derived.count)
        return status == kCCSuccess ? SymmetricKey(data: derived) : nil
    }

    static func seal(_ key: SymmetricKey, _ data: Data) throws -> String {
        guard let combined = try AES.GCM.seal(data, using: key).combined else { throw SyncError.unreadable }
        return combined.base64EncodedString()
    }

    static func open(_ key: SymmetricKey, _ text: String) throws -> Data {
        guard let data = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)), data.count >= 28 else {
            throw SyncError.unreadable
        }
        return try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: key)
    }
}

/// The key lives in the Keychain, on this device only.
enum SyncKeychain {
    private static let base: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "MyBrowserSync",   // kept from the old name so a saved sync key is still found
        kSecAttrAccount as String: "key",
    ]
    static func save(_ key: SymmetricKey) {
        delete()
        var item = base
        item[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }
    static func load() -> SymmetricKey? {
        var query = base
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return SymmetricKey(data: data)
    }
    static func delete() { SecItemDelete(base as CFDictionary) }
}

// MARK: - The folder

/// Reading and writing in the sync folder. Cloud folders can change underneath us, so every
/// read and write goes through NSFileCoordinator, which also downloads files the cloud
/// service hasn't brought onto this device yet.
struct SyncFolder {
    let root: URL
    var dir: URL { root.appendingPathComponent(SyncFormat.folderName, isDirectory: true) }
    var keyURL: URL { dir.appendingPathComponent("key.json") }
    func deviceURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).sync") }

    /// Runs `body` with permission to use the folder the person chose.
    @discardableResult
    func access<T>(_ body: () throws -> T) rethrows -> T {
        let granted = root.startAccessingSecurityScopedResource()
        defer { if granted { root.stopAccessingSecurityScopedResource() } }
        return try body()
    }

    func read(_ url: URL) throws -> Data {
        var coordinationError: NSError?
        var result: Result<Data, Error> = .failure(SyncError.unreadable)
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinationError) { url in
            result = Result { try Data(contentsOf: url) }
        }
        if let coordinationError { throw coordinationError }
        return try result.get()
    }

    func write(_ data: Data, to url: URL) throws {
        var coordinationError: NSError?
        var result: Result<Void, Error> = .success(())
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordinationError) { url in
            result = Result { try data.write(to: url, options: .atomic) }
        }
        if let coordinationError { throw coordinationError }
        try result.get()
    }

    /// Is there a file here, or an iCloud placeholder for one not downloaded yet (".name.icloud")?
    func exists(_ url: URL) -> Bool {
        let fm = FileManager.default
        if fm.fileExists(atPath: url.path) { return true }
        let placeholder = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
        if fm.fileExists(atPath: placeholder.path) {
            try? fm.startDownloadingUbiquitousItem(at: url)
            return true
        }
        return false
    }

    func keyFile() throws -> SyncKeyFile? {
        guard exists(keyURL) else { return nil }
        let k = try JSONDecoder().decode(SyncKeyFile.self, from: read(keyURL))
        guard k.v == SyncFormat.version, k.kdf == "pbkdf2-sha256" else { throw SyncError.newerVersion }
        return k
    }

    /// Starts a new sync in this folder and returns the key.
    func create(passphrase: String) throws -> SymmetricKey {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var salt = Data(count: 16)
        let ok = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        guard ok == errSecSuccess, let key = SyncCrypto.deriveKey(passphrase, salt: salt, iterations: SyncFormat.iterations) else {
            throw SyncError.unreadable
        }
        let k = SyncKeyFile(v: SyncFormat.version, kdf: "pbkdf2-sha256", iterations: SyncFormat.iterations,
                            salt: salt.base64EncodedString(), check: try SyncCrypto.seal(key, Data(SyncFormat.checkText.utf8)))
        try write(JSONEncoder().encode(k), to: keyURL)
        return key
    }

    /// Joins the sync in this folder. Returns the key, or nil if the passphrase is wrong.
    func join(passphrase: String) throws -> SymmetricKey? {
        guard let k = try keyFile() else { throw SyncError.notSetUp }
        guard let salt = Data(base64Encoded: k.salt),
              let key = SyncCrypto.deriveKey(passphrase, salt: salt, iterations: k.iterations) else { throw SyncError.unreadable }
        guard let check = try? SyncCrypto.open(key, k.check), String(decoding: check, as: UTF8.self) == SyncFormat.checkText else {
            return nil
        }
        return key
    }

    /// Every other device's snapshot. Files that can't be read are counted, not fatal.
    func readDevices(key: SymmetricKey, ownID: String) throws -> (snapshots: [SyncSnapshot], unreadable: Int) {
        guard FileManager.default.fileExists(atPath: dir.path) else { throw SyncError.folderMissing }
        var names = Set<String>()
        for name in try FileManager.default.contentsOfDirectory(atPath: dir.path) {
            if name.hasSuffix(".sync") {
                names.insert(name)
            } else if name.hasPrefix("."), name.hasSuffix(".sync.icloud") {
                let real = String(name.dropFirst().dropLast(".icloud".count))
                try? FileManager.default.startDownloadingUbiquitousItem(at: dir.appendingPathComponent(real))
                names.insert(real)
            }
        }
        var snapshots: [SyncSnapshot] = []
        var unreadable = 0
        for name in names where name != "\(ownID).sync" {
            do {
                let text = String(decoding: try read(dir.appendingPathComponent(name)), as: UTF8.self)
                let s = try JSONDecoder().decode(SyncSnapshot.self, from: SyncCrypto.open(key, text))
                if s.v == SyncFormat.version { snapshots.append(s) }
            } catch {
                unreadable += 1
            }
        }
        return (snapshots, unreadable)
    }

    func writeDevice(_ snapshot: SyncSnapshot, key: SymmetricKey) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try write(Data(try SyncCrypto.seal(key, JSONEncoder().encode(snapshot)).utf8), to: deviceURL(snapshot.device.id))
    }

    func modified(_ url: URL) -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
    }
}

// MARK: - The engine

/// Another device in the sync, as last seen.
struct SyncPeer: Identifiable, Equatable {
    let id: String
    let name: String
    let platform: String
    let updated: Date
}

@MainActor
final class SyncEngine: ObservableObject {
    struct Stored: Codable {
        var deviceID = UUID().uuidString
        var folderBookmark: Data?
        var folderName: String?
        var kinds = SyncKinds()
        var bookmarkDeletions: [SyncDeletion] = []
        var historyClears: [SyncClear] = []
        var written = ""
    }

    @Published private(set) var stored = Stored()
    @Published private(set) var busy = false
    @Published private(set) var lastSync: Date?
    @Published private(set) var error: String?
    @Published private(set) var peers: [SyncPeer] = []
    @Published private(set) var unreadable = 0

    weak var model: BrowserModel?
    private var timer: Timer?
    private var soon: Task<Void, Never>?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private let defaultsKey = "sync"

    var isOn: Bool { stored.folderBookmark != nil }

    init() {
        if let data = UserDefaults.standard.data(forKey: defaultsKey),
           let saved = try? JSONDecoder().decode(Stored.self, from: data) {
            stored = saved
        }
        save()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(stored) { UserDefaults.standard.set(data, forKey: defaultsKey) }
    }

    private var thisDevice: SyncDevice {
        SyncDevice(id: stored.deviceID, name: UIDevice.current.name, platform: UIDevice.current.model)
    }

    private func folder() -> SyncFolder? {
        guard let bookmark = stored.folderBookmark else { return nil }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale) else { return nil }
        if stale, let fresh = SyncFolder(root: url).access({ try? url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil) }) {
            stored.folderBookmark = fresh
            save()
        }
        return SyncFolder(root: url)
    }

    // MARK: Changes made on this device

    func bookmarkAdded(_ url: String) {
        stored.bookmarkDeletions.removeAll { $0.url == url }
        save()
        syncSoon()
    }

    func bookmarksImported(_ urls: Set<String>) {
        stored.bookmarkDeletions.removeAll { urls.contains($0.url) }
        save()
        syncSoon()
    }

    func bookmarksRemoved(_ urls: Set<String>) {
        let now = Date().ms
        stored.bookmarkDeletions.removeAll { urls.contains($0.url) }
        stored.bookmarkDeletions += urls.sorted().map { SyncDeletion(url: $0, deleted: now) }
        save()
        syncSoon()
    }

    func bookmarkRemoved(_ url: String) {
        stored.bookmarkDeletions.removeAll { $0.url == url }
        stored.bookmarkDeletions.append(SyncDeletion(url: url, deleted: Date().ms))
        save()
        syncSoon()
    }

    func historyCleared(from: Date, to: Date) {
        stored.historyClears.append(SyncClear(from: from.ms, to: to.ms))
        save()
        syncSoon()
    }

    /// One page removed from History: removed on your other devices too.
    func historyEntryRemoved(url: String, last: Date) {
        stored.historyClears.append(SyncClear(from: last.ms, to: last.ms, url: url, at: Date().ms))
        save()
        syncSoon()
    }

    func setKinds(_ kinds: SyncKinds) {
        stored.kinds = kinds
        stored.written = ""
        save()
        syncSoon(after: 0.5)
    }

    // MARK: Setting up

    enum FolderCheck: Equatable { case new, existing, problem(String) }

    /// What's in the folder the person picked: nothing yet, or a sync to join.
    func check(_ url: URL) async -> FolderCheck {
        let f = SyncFolder(root: url)
        return await Task.detached { () -> FolderCheck in
            f.access { () -> FolderCheck in
                do {
                    let existing = try f.keyFile()
                    return existing == nil ? FolderCheck.new : FolderCheck.existing
                } catch let e as SyncError {
                    return FolderCheck.problem(e.localizedDescription)
                } catch {
                    return FolderCheck.problem("The sync data in this folder can’t be read. It may still be downloading. Try again in a moment.")
                }
            }
        }.value
    }

    private enum StartOutcome { case started(SymmetricKey, Data), wrongPassphrase, failed(String) }

    /// Starts (or joins) sync in the folder. Returns an error message, or nil when it worked.
    func start(in url: URL, passphrase: String) async -> String? {
        guard passphrase.utf16.count >= 8 else { return "Use a passphrase of at least 8 characters." }
        let f = SyncFolder(root: url)
        let outcome = await Task.detached { () -> StartOutcome in
            f.access { () -> StartOutcome in
                do {
                    let bookmark = try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
                    if try f.keyFile() == nil {
                        return StartOutcome.started(try f.create(passphrase: passphrase), bookmark)
                    }
                    guard let key = try f.join(passphrase: passphrase) else { return StartOutcome.wrongPassphrase }
                    return StartOutcome.started(key, bookmark)
                } catch {
                    return StartOutcome.failed((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
                }
            }
        }.value
        switch outcome {
        case .failed(let message): return "Couldn’t set up sync: \(message)"
        case .wrongPassphrase: return "That passphrase doesn’t match the one used on your other devices."
        case .started(let key, let bookmark):
            SyncKeychain.save(key)
            stored.folderBookmark = bookmark
            stored.folderName = url.lastPathComponent
            stored.written = ""
            save()
            await sync()
            startTimer()
            return nil
        }
    }

    func turnOff() {
        if let f = folder() {
            let own = f.deviceURL(stored.deviceID)
            f.access { try? FileManager.default.removeItem(at: own) } // take this device out of the folder
        }
        SyncKeychain.delete()
        stored.folderBookmark = nil
        stored.folderName = nil
        stored.written = ""
        save()
        timer?.invalidate()
        timer = nil
        error = nil
        peers = []
        unreadable = 0
        lastSync = nil
    }

    // MARK: Syncing

    func appBecameActive() {
        guard isOn else { return }
        startTimer()
        Task { await sync() }
    }

    func appWentToBackground() {
        timer?.invalidate()
        timer = nil
        guard isOn else { return }
        endBackgroundTask()
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Sync") { [weak self] in
            // Out of time: iOS calls this on the main thread, and it must end the task before returning.
            MainActor.assumeIsolated { self?.endBackgroundTask() }
        }
        Task {
            await sync()
            endBackgroundTask()
        }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    private func startTimer() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.sync() }
        }
    }

    /// After a change here, sync shortly (several quick changes go out together).
    func syncSoon(after seconds: Double = 4) {
        guard isOn else { return }
        soon?.cancel()
        soon = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { await self?.sync() }
        }
    }

    func sync() async {
        guard isOn, !busy, let model, let f = folder() else { return }
        guard let key = SyncKeychain.load() else { error = SyncError.noKey.errorDescription; return }
        busy = true
        defer { busy = false }

        let kinds = stored.kinds
        let ownID = stored.deviceID
        do {
            let (snapshots, unreadable) = try await Task.detached {
                try f.access { try f.readDevices(key: key, ownID: ownID) }
            }.value
            // Take this device's data only now, after the (possibly slow) read: from here to
            // applying the result nothing else runs, so no change made meanwhile is lost.
            let local = SyncData(
                bookmarks: model.bookmarks.map { SyncBookmark(url: $0.url.absoluteString, title: $0.title, added: $0.added ?? 0, modified: $0.modified ?? 0, folder: $0.folder) },
                bookmarkDeletions: stored.bookmarkDeletions,
                history: model.history.map { SyncHistory(url: $0.url.absoluteString, title: $0.title, visits: $0.visits, last: $0.last.ms) },
                historyClears: stored.historyClears,
                settings: SettingsStore.shared.values)
            let now = Date().ms
            let merged = SyncMerge.merge(local, snapshots, kinds: kinds, now: now)

            if kinds.bookmarks { model.applySynced(bookmarks: merged.bookmarks) }
            if kinds.history { model.applySynced(history: merged.history) }
            if kinds.settings { SettingsStore.shared.replaceAll(merged.settings) }
            stored.bookmarkDeletions = merged.bookmarkDeletions
            stored.historyClears = merged.historyClears

            // Write our file only when what's in it would change (or once a day, to show we're here).
            var snapshot = SyncSnapshot(
                v: SyncFormat.version, device: thisDevice, updated: 0,
                bookmarks: kinds.bookmarks ? merged.bookmarks : [],
                bookmarkDeletions: kinds.bookmarks ? merged.bookmarkDeletions : [],
                history: kinds.history ? Array(merged.history.prefix(SyncFormat.historyLimit)) : [],
                historyClears: kinds.history ? merged.historyClears : [],
                settings: kinds.settings ? merged.settings : [:])
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            let hash = SHA256.hash(data: try encoder.encode(snapshot)).map { String(format: "%02x", $0) }.joined()
            let ownURL = f.deviceURL(ownID)
            let lastWrite = f.access { f.modified(ownURL) }
            if hash != stored.written || lastWrite.map({ Date().timeIntervalSince($0) > 86_400 }) ?? true {
                snapshot.updated = now
                let toWrite = snapshot
                try await Task.detached { try f.access { try f.writeDevice(toWrite, key: key) } }.value
                stored.written = hash
            }
            save()

            lastSync = Date()
            error = nil
            self.unreadable = unreadable
            peers = snapshots
                .map { SyncPeer(id: $0.device.id, name: $0.device.name, platform: $0.device.platform, updated: Date(ms: $0.updated)) }
                .sorted { $0.updated > $1.updated }
        } catch {
            self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }
}

// MARK: - The Sync screen in Settings

@MainActor
struct SyncView: View {
    @ObservedObject var sync: SyncEngine
    @State private var picking = false
    @State private var chosen: URL?
    @State private var check: SyncEngine.FolderCheck?
    @State private var pass1 = ""
    @State private var pass2 = ""
    @State private var working = false
    @State private var setupError: String?
    @State private var confirmOff = false

    var body: some View {
        Form {
            if sync.isOn { onView } else if let chosen, let check { setupView(chosen, check) } else { offView }
        }
        .navigationTitle("Sync")
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
            guard case .success(let url) = result else { return }
            Task {
                pass1 = ""
                pass2 = ""
                setupError = nil
                check = await sync.check(url)
                chosen = url
            }
        }
        .confirmationDialog("Turn off sync on this device?", isPresented: $confirmOff, titleVisibility: .visible) {
            Button("Turn Off", role: .destructive) { sync.turnOff() }
        } message: {
            Text("Your bookmarks and history stay on this device and your others.")
        }
    }

    // Off
    @ViewBuilder private var offView: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text("Your bookmarks, history and settings on all your devices").font(.headline)
                Text("Sync works through a folder that iCloud Drive, OneDrive, Dropbox or Google Drive already keeps the same on your devices. Everything in it is encrypted with a passphrase only you know, so the cloud service can’t read it.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            Button("Choose a Folder…") { picking = true }
        } footer: {
            Text("Pick the same folder on each device. On a Windows PC, iCloud Drive shows up in File Explorer once iCloud for Windows is installed; OneDrive and Dropbox work on iPhone through their apps.")
        }
    }

    // Choosing a passphrase, or entering it to join
    @ViewBuilder private func setupView(_ url: URL, _ check: SyncEngine.FolderCheck) -> some View {
        Section("Folder") {
            LabeledContent(url.lastPathComponent) { Button("Change…") { picking = true }.disabled(working) }
        }
        switch check {
        case .problem(let message):
            Section { Text(message).foregroundStyle(.red) }
            Section { Button("Cancel") { chosen = nil; self.check = nil } }
        case .new, .existing:
            let joining = check == .existing
            Section {
                SecureField("Passphrase (at least 8 characters)", text: $pass1)
                    .textContentType(joining ? .password : .newPassword)
                if !joining {
                    SecureField("Type it again", text: $pass2).textContentType(.newPassword)
                }
                if let setupError { Text(setupError).font(.footnote).foregroundStyle(.red) }
            } header: {
                Text(joining ? "Join your other devices" : "Choose a passphrase")
            } footer: {
                Text(joining
                     ? "This folder already has synced data. Enter the passphrase you chose when you set it up."
                     : "You’ll enter it once on each device. Keep it somewhere safe: if you forget it, it can’t be recovered, and you’d have to start sync over.")
            }
            Section {
                Button {
                    Task { await start(url, joining: joining) }
                } label: {
                    HStack {
                        Text(joining ? "Join" : "Start Syncing")
                        Spacer()
                        if working { ProgressView() }
                    }
                }
                .disabled(working || pass1.isEmpty)
                Button("Cancel", role: .cancel) { chosen = nil; self.check = nil }.disabled(working)
            }
        }
    }

    private func start(_ url: URL, joining: Bool) async {
        if pass1.utf16.count < 8 { setupError = "Use a passphrase of at least 8 characters."; return }
        if !joining && pass1 != pass2 { setupError = "The two passphrases don’t match."; return }
        working = true
        setupError = await sync.start(in: url, passphrase: pass1)
        working = false
        if setupError == nil { pass1 = ""; pass2 = ""; chosen = nil; check = nil }
    }

    // On
    @ViewBuilder private var onView: some View {
        Section {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    if sync.busy {
                        Text("Syncing…")
                    } else if let error = sync.error {
                        Text("Sync isn’t working").foregroundStyle(.red)
                        Text(error).font(.footnote).foregroundStyle(.secondary)
                    } else if let last = sync.lastSync {
                        Text("Synced \(last, format: .relative(presentation: .named))")
                    } else {
                        Text("Waiting to sync")
                    }
                }
                Spacer()
                Button("Sync Now") { Task { await sync.sync() } }.disabled(sync.busy)
            }
            LabeledContent("Folder", value: sync.stored.folderName ?? "")
        }
        Section("What to sync") {
            Toggle("Bookmarks", isOn: kind(\.bookmarks))
            Toggle(isOn: kind(\.history)) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("History")
                    Text("The most recent 2,000 pages.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            Toggle(isOn: kind(\.settings)) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Settings")
                    Text("Search engine and home page.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        Section {
            LabeledContent(UIDevice.current.name, value: "This device")
            if sync.peers.isEmpty {
                Text("No other devices yet").foregroundStyle(.secondary)
            }
            ForEach(sync.peers) { peer in
                LabeledContent {
                    Text(peer.updated, format: .relative(presentation: .named))
                } label: {
                    Text(peer.name)
                    Text(peer.platform)
                }
            }
        } header: {
            Text("Devices")
        } footer: {
            if sync.unreadable > 0 {
                Text("Couldn’t read the data from \(sync.unreadable) device\(sync.unreadable == 1 ? "" : "s"). It may still be downloading, or use a different passphrase.")
                    .foregroundStyle(.red)
            } else if sync.peers.isEmpty {
                Text("Set up sync with the same folder and passphrase on your other devices.")
            }
        }
        Section {
            Button("Turn Off Sync…", role: .destructive) { confirmOff = true }
        }
    }

    private func kind(_ path: WritableKeyPath<SyncKinds, Bool>) -> Binding<Bool> {
        Binding(
            get: { sync.stored.kinds[keyPath: path] },
            set: { var k = sync.stored.kinds; k[keyPath: path] = $0; sync.setKinds(k) }
        )
    }
}
