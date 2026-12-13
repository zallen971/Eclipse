import SwiftUI
import WebKit
import Combine

/// One file being downloaded, or already downloaded.
@MainActor
final class DownloadItem: ObservableObject, Identifiable {
    enum State { case downloading, finished, cancelled, failed }

    let id = UUID()
    let started = Date()
    @Published var name: String
    @Published var fileURL: URL?
    @Published var received: Int64 = 0
    @Published var total: Int64 = 0      // 0 or less when the size isn't known
    @Published var state: State = .downloading
    fileprivate weak var download: WKDownload?
    fileprivate var progressWatch: AnyCancellable?

    init(name: String) { self.name = name }

    var fraction: Double { total > 0 ? Double(received) / Double(total) : 0 }

    func cancel() { download?.cancel { _ in } }
}

/// Saves downloads into the app's Documents/Downloads folder. That folder shows up in the
/// Files app under On My iPhone › My Browser (see the Info.plist keys in project.yml).
@MainActor
final class DownloadStore: NSObject, ObservableObject, WKDownloadDelegate {
    @Published private(set) var items: [DownloadItem] = []   // newest first
    @Published private(set) var activeCount = 0

    private var byDownload: [ObjectIdentifier: DownloadItem] = [:]

    static var folder: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Downloads", isDirectory: true)
    }

    func track(_ download: WKDownload) {
        let item = DownloadItem(name: download.originalRequest?.url?.lastPathComponent ?? "Download")
        item.download = download
        download.delegate = self
        byDownload[ObjectIdentifier(download)] = item
        items.insert(item, at: 0)
        item.progressWatch = download.progress.publisher(for: \.fractionCompleted)
            .receive(on: DispatchQueue.main)
            .sink { [weak item, weak download] _ in
                guard let item, let progress = download?.progress else { return }
                item.received = progress.completedUnitCount
                item.total = progress.totalUnitCount
            }
        refreshCount()
    }

    func clearFinished() {
        items.removeAll { $0.state != .downloading }
    }

    /// Settings › Clear Browsing Data: forget finished downloads started since `date` (the files stay).
    func clearFinished(since date: Date) {
        items.removeAll { $0.state != .downloading && $0.started >= date }
    }

    /// Delete the file and forget it.
    func delete(_ item: DownloadItem) {
        if let url = item.fileURL { try? FileManager.default.removeItem(at: url) }
        items.removeAll { $0.id == item.id }
    }

    private func refreshCount() {
        activeCount = items.filter { $0.state == .downloading }.count
    }

    private func finish(_ download: WKDownload, _ state: DownloadItem.State) {
        guard let item = byDownload.removeValue(forKey: ObjectIdentifier(download)) else { return }
        item.state = state
        item.progressWatch = nil
        if state == .finished, let url = item.fileURL,
           let size = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int64 {
            item.received = size
            item.total = size
        }
        refreshCount()
    }

    // MARK: WKDownloadDelegate

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        let folder = Self.folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // "report.pdf", then "report (1).pdf", … if the name is taken.
        let name = suggestedFilename.isEmpty ? "Download" : suggestedFilename
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        var candidate = folder.appendingPathComponent(name)
        var n = 1
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = folder.appendingPathComponent(ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)")
            n += 1
        }
        if let item = byDownload[ObjectIdentifier(download)] {
            item.name = candidate.lastPathComponent
            item.fileURL = candidate
            item.total = response.expectedContentLength
        }
        return candidate
    }

    func downloadDidFinish(_ download: WKDownload) {
        finish(download, .finished)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let cancelled = (error as NSError).code == NSURLErrorCancelled
        finish(download, cancelled ? .cancelled : .failed)
    }
}
