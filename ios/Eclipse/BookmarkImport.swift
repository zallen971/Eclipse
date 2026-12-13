import Foundation

/// Reads a bookmarks file: the HTML file every browser can export (Chrome, Edge, Firefox,
/// Safari and others). Bookmarks here are one flat list, so folders are flattened and the
/// order is kept. The desktop browser reads the same format (desktop/import.js).
enum BookmarkImport {
    struct Item {
        let title: String
        let url: URL
        /// Milliseconds since 1970, if the file says when it was added.
        let added: Double?
    }

    static func parse(_ html: String) -> [Item] {
        let ns = html as NSString
        var out: [Item] = []
        for m in linkPattern.matches(in: html, range: NSRange(location: 0, length: ns.length)) {
            let attrs = attributes(ns.substring(with: m.range(at: 1)))
            let href = decodeEntities(attrs["href"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: href), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { continue }
            let rawTitle = tagPattern.stringByReplacingMatches(
                in: ns.substring(with: m.range(at: 2)), range: NSRange(location: 0, length: m.range(at: 2).length), withTemplate: "")
            let title = decodeEntities(rawTitle)
                .components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
            var added: Double?
            if let d = Double(attrs["add_date"] ?? ""), d > 0 {
                // Seconds, though a few browsers write milliseconds or microseconds.
                added = (d > 1e14 ? d / 1000 : d > 1e11 ? d : d * 1000).rounded()
            }
            out.append(Item(title: title, url: url, added: added))
        }
        return out
    }

    private static let linkPattern = try! NSRegularExpression(pattern: #"<a\s([^>]*)>([\s\S]*?)</a>"#, options: [.caseInsensitive])
    private static let tagPattern = try! NSRegularExpression(pattern: #"<[^>]*>"#)
    private static let attrPattern = try! NSRegularExpression(pattern: #"([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#)
    private static let entityPattern = try! NSRegularExpression(pattern: #"&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);"#)
    private static let named = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " "]

    private static func attributes(_ s: String) -> [String: String] {
        let ns = s as NSString
        var out: [String: String] = [:]
        for m in attrPattern.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            let name = ns.substring(with: m.range(at: 1)).lowercased()
            for i in 2...4 where m.range(at: i).location != NSNotFound {
                out[name] = ns.substring(with: m.range(at: i))
                break
            }
        }
        return out
    }

    private static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        let ns = s as NSString
        var out = ""
        var last = 0
        for m in entityPattern.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let e = ns.substring(with: m.range(at: 1))
            var rep: String?
            if e.hasPrefix("#x") || e.hasPrefix("#X") {
                rep = UInt32(e.dropFirst(2), radix: 16).flatMap { Unicode.Scalar($0) }.map { String(Character($0)) }
            } else if e.hasPrefix("#") {
                rep = UInt32(e.dropFirst(), radix: 10).flatMap { Unicode.Scalar($0) }.map { String(Character($0)) }
            } else {
                rep = named[e.lowercased()]
            }
            out += rep ?? ns.substring(with: m.range)
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
}
