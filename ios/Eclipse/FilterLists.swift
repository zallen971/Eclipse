import Foundation

/// Turns Adblock Plus–style filter lists (EasyList, EasyPrivacy) into WebKit content-blocking rules.
///
/// WebKit can't run those lists as they are: it takes JSON rules whose address patterns are a small
/// subset of regular expressions. This converts what maps cleanly and skips the rest, preferring to
/// miss an ad over breaking a page:
/// - Address rules (`||ads.example^`, `/banner/*.gif`, with options such as `$third-party`,
///   `$script`, `$domain=`) become block rules; `@@` exceptions come after them and undo them.
/// - `@@||site^$document` (a whole site exempt) becomes an exception for every load on that site.
/// - Hiding rules for named sites (`example.com##.ad`) hide those elements on those sites. Hiding
///   rules for every site are left out: they're where most breakage comes from.
/// - Regular-expression rules, and options WebKit has no equivalent for (`$csp`, `$redirect`,
///   `$removeparam`, …), are skipped.
///
/// Kept free of UIKit so it can be tested on a Mac (ios/Tests/FilterLists).
enum FilterLists {
    /// The lists: EasyList (ads) and EasyPrivacy (trackers), as on desktop.
    static let sources = [
        URL(string: "https://easylist.to/easylist/easylist.txt")!,
        URL(string: "https://easylist.to/easylist/easyprivacy.txt")!,
    ]

    /// WebKit takes at most 150,000 rules in one list.
    static let maxRules = 150_000

    struct Converted {
        /// Address rules that block, and exceptions that undo them.
        var blocks: [[String: Any]] = []
        var exceptions: [[String: Any]] = []
        /// Element-hiding rules.
        var cosmetic: [[String: Any]] = []
        var skipped = 0

        /// The address rules as WebKit lists. They're more than one list can hold, so the blocks are
        /// split across lists, each ending with all the exceptions (an exception only undoes rules
        /// before it in its own list).
        var networkLists: [[[String: Any]]] {
            let room = max(1000, maxRules - exceptions.count)
            return stride(from: 0, to: max(blocks.count, 1), by: room).map { start in
                Array(blocks[start..<min(start + room, blocks.count)]) + exceptions
            }
        }

        var ruleCount: Int { blocks.count + exceptions.count + cosmetic.count }
    }

    static func convert(_ lists: [String]) -> Converted {
        var blocks: [[String: Any]] = []
        var exceptions: [[String: Any]] = []
        var hiding: [String: [String]] = [:] // selector -> sites
        var hidingOrder: [String] = []
        var exemptHiding = Set<String>()     // "site#selector" from site#@#selector
        var skipped = 0
        var seen = Set<Substring>()           // the lists overlap

        for list in lists {
            for raw in list.split(whereSeparator: \.isNewline) {
                let line = raw.trimmingCharacters(in: .whitespaces)
                if line.isEmpty || line.hasPrefix("!") || line.hasPrefix("[") { continue }
                if !seen.insert(Substring(line)).inserted { continue }

                if let r = line.range(of: "#@#") {
                    for site in line[..<r.lowerBound].split(separator: ",") {
                        exemptHiding.insert("\(site.lowercased())#\(line[r.upperBound...])")
                    }
                    continue
                }
                if let r = line.range(of: "##") {
                    let sites = String(line[..<r.lowerBound])
                    let selector = String(line[r.upperBound...])
                    guard let domains = hidingSites(sites), isPlainSelector(selector) else { skipped += 1; continue }
                    if hiding[selector] == nil { hidingOrder.append(selector) }
                    hiding[selector, default: []].append(contentsOf: domains)
                    continue
                }
                // Other cosmetic or scriptlet syntaxes (#?#, #$#, #%#, $$, …).
                if line.contains("#?#") || line.contains("#$#") || line.contains("#%#") || line.contains("$$") {
                    skipped += 1
                    continue
                }

                if let rules = networkRules(line) {
                    if line.hasPrefix("@@") { exceptions += rules } else { blocks += rules }
                } else {
                    skipped += 1
                }
            }
        }

        var out = Converted()
        out.blocks = blocks
        out.exceptions = Array(exceptions.prefix(maxRules - 1000))
        for selector in hidingOrder {
            let sites = Array(Set(hiding[selector] ?? []).filter { !exemptHiding.contains("\($0)#\(selector)") }).sorted()
            if sites.isEmpty { continue }
            out.cosmetic.append([
                "trigger": ["url-filter": ".*", "if-domain": sites.map { "*" + $0 }],
                "action": ["type": "css-display-none", "selector": selector],
            ])
        }
        if out.cosmetic.count > maxRules {
            skipped += out.cosmetic.count - maxRules
            out.cosmetic = Array(out.cosmetic.prefix(maxRules))
        }
        out.skipped = skipped
        return out
    }

    // MARK: Hiding rules

    /// The sites a hiding rule names, or nil to skip it (no sites means every site; a `~site`
    /// exclusion can't be combined with sites in one WebKit rule).
    private static func hidingSites(_ s: String) -> [String]? {
        guard !s.isEmpty else { return nil }
        var out: [String] = []
        for d in s.split(separator: ",") {
            let d = d.lowercased()
            guard !d.hasPrefix("~"), isDomain(d) else { return nil }
            out.append(d)
        }
        return out.isEmpty ? nil : out
    }

    /// Plain CSS that WebKit can use as is: no list-specific extensions.
    static func isPlainSelector(_ s: String) -> Bool {
        guard !s.isEmpty, s.count < 1000, s.allSatisfy({ $0.isASCII }), !s.contains("\\") else { return false }
        let unsupported = [":-abp-", ":has", ":xpath", ":matches-", ":style(", ":remove", ":upward", ":contains",
                           ":min-text-length", ":watch-attr", ":others", ":if", "+js(", ":nth-ancestor", ":matches-path",
                           ":-ext-"]
        return !unsupported.contains { s.contains($0) }
    }

    // MARK: Address rules

    private static let typeMap: [String: [String]] = [
        "script": ["script"], "image": ["image"], "stylesheet": ["style-sheet"], "css": ["style-sheet"],
        "font": ["font"], "media": ["media"], "xmlhttprequest": ["raw"], "xhr": ["raw"], "websocket": ["raw"],
        "other": ["raw"], "ping": ["raw"], "object": ["raw"], "subdocument": ["document"], "frame": ["document"],
    ]
    private static let allTypes = ["script", "image", "style-sheet", "font", "media", "raw", "document"]

    static func networkRules(_ line: String) -> [[String: Any]]? {
        var text = line
        let exception = text.hasPrefix("@@")
        if exception { text.removeFirst(2) }

        // Options come after the last $ (if what follows looks like options).
        var pattern = text
        var options: [String] = []
        // Options come after the last $ when what follows starts like one ("script", "~image",
        // "domain=…"); a value may hold anything (e.g. $csp=script-src 'none').
        if let dollar = text.lastIndex(of: "$") {
            let tail = text[text.index(after: dollar)...]
            let name = tail.prefix { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "~" }
            let next = tail.dropFirst(name.count).first
            if !name.isEmpty, next == nil || next == "," || next == "=" {
                pattern = String(text[..<dollar])
                options = tail.split(separator: ",").map { $0.lowercased() }
            }
        }

        var trigger: [String: Any] = [:]
        var include: [String] = []   // resource types listed
        var exclude: [String] = []   // ~types
        var wholeSite = false        // @@…$document
        for opt in options {
            if let v = opt.split(separator: "=", maxSplits: 1).dropFirst().first, opt.hasPrefix("domain=") {
                var ifDomain: [String] = [], unlessDomain: [String] = []
                for d in v.split(separator: "|") {
                    let neg = d.hasPrefix("~")
                    let name = neg ? String(d.dropFirst()) : String(d)
                    guard isDomain(name) else { return nil }
                    if neg { unlessDomain.append("*" + name) } else { ifDomain.append("*" + name) }
                }
                if !ifDomain.isEmpty && !unlessDomain.isEmpty { return nil } // WebKit can't say both
                if !ifDomain.isEmpty { trigger["if-domain"] = ifDomain }
                if !unlessDomain.isEmpty { trigger["unless-domain"] = unlessDomain }
                continue
            }
            switch opt {
            case "third-party", "3p": trigger["load-type"] = ["third-party"]
            case "~third-party", "1p", "first-party", "~3p": trigger["load-type"] = ["first-party"]
            case "match-case": trigger["url-filter-is-case-sensitive"] = true
            case "important": break
            case "document", "doc":
                guard exception else { return nil } // blocking whole pages: no
                wholeSite = true
            case "popup":
                guard !exception else { return nil }
                include.append("popup")
            default:
                if let t = typeMap[opt] { include += t; continue }
                if opt.hasPrefix("~"), let t = typeMap[String(opt.dropFirst())] { exclude += t; continue }
                return nil // an option WebKit has no equivalent for
            }
        }

        if wholeSite {
            // "@@||example.com^$document": nothing is blocked on that site.
            guard options.allSatisfy({ ["document", "doc", "important"].contains($0) }),
                  pattern.hasPrefix("||"), let host = bareHost(String(pattern.dropFirst(2))) else { return nil }
            return [["trigger": ["url-filter": ".*", "if-domain": ["*" + host]], "action": ["type": "ignore-previous-rules"]]]
        }

        guard let filter = urlFilter(pattern) else { return nil }
        // A pattern that's too general (or matches everything) needs the site limit to be safe.
        let literal = filter.replacingOccurrences(of: ".*", with: "").filter { $0.isLetter || $0.isNumber }
        if literal.count < 3 && trigger["if-domain"] == nil { return nil }
        trigger["url-filter"] = filter

        var types = include
        if !exclude.isEmpty { types = (types.isEmpty ? allTypes : types).filter { !exclude.contains($0) } }
        if types.isEmpty {
            if exception { return [rule(trigger, types: nil, exception: true)] }
            // No type given: everything but the page you opened. Frames (a rule of their own, below)
            // only for rules naming a site: ad frames come from ad servers, and it keeps the count
            // within WebKit's limit.
            types = pattern.hasPrefix("||") ? allTypes : allTypes.filter { $0 != "document" }
        }
        var unique: [String] = []
        for t in types where !unique.contains(t) { unique.append(t) }
        // "document" here means a frame inside a page, never the page you opened: WebKit needs that
        // said with load-context, which applies to the whole rule, so frames get a rule of their own.
        var rules: [[String: Any]] = []
        let others = unique.filter { $0 != "document" }
        if !others.isEmpty { rules.append(rule(trigger, types: others, exception: exception)) }
        if unique.contains("document") {
            var t = trigger
            t["load-context"] = ["child-frame"]
            rules.append(rule(t, types: ["document"], exception: exception))
        }
        return rules
    }

    private static func rule(_ trigger: [String: Any], types: [String]?, exception: Bool) -> [String: Any] {
        var t = trigger
        if let types { t["resource-type"] = types }
        return ["trigger": t, "action": ["type": exception ? "ignore-previous-rules" : "block"]]
    }

    /// An ABP address pattern as a WebKit url-filter, or nil if it can't be expressed.
    static func urlFilter(_ p: String) -> String? {
        var p = p
        guard !p.isEmpty, p.allSatisfy({ $0.isASCII }) else { return nil }
        if p.count > 2 && p.hasPrefix("/") && p.hasSuffix("/") { return nil } // a regular expression
        if p.contains("{") || p.contains("}") || p.contains("\\") || p.contains("\"") { return nil }

        var prefix = ""
        if p.hasPrefix("||") {
            prefix = "^[^:]+://+([^:/]+\\.)?"
            p.removeFirst(2)
        } else if p.hasPrefix("|") {
            prefix = "^"
            p.removeFirst()
        }
        var suffix = ""
        if p.hasSuffix("|") {
            suffix = "$"
            p.removeLast()
        }
        if p.contains("|") { return nil }
        // A ^ at the very end may also be the end of the address. After a host name there's always a
        // "/" or ":" next, so keep it there; after a path, drop it (matching a little more).
        if p.hasSuffix("^") && suffix.isEmpty {
            let body = p.dropLast()
            if body.contains("/") { p = String(body) }
        }

        var out = prefix
        for ch in p {
            switch ch {
            case "*": out += ".*"
            case "^": out += "[^a-z0-9_.%-]"
            case ".", "?", "+", "(", ")", "[", "]", "$": out += "\\" + String(ch)
            default: out.append(ch)
            }
        }
        out += suffix
        // Unanchored filters match anywhere, so outer .* add nothing.
        while out.hasPrefix(".*") { out.removeFirst(2) }
        while out.hasSuffix(".*") && !out.hasSuffix("\\.*") { out.removeLast(2) }
        while out.contains(".*.*") { out = out.replacingOccurrences(of: ".*.*", with: ".*") }
        return out.isEmpty ? nil : out
    }

    /// "example.com^" or "example.com" -> "example.com"; nil if it isn't just a host name.
    private static func bareHost(_ s: String) -> String? {
        var h = s.lowercased()
        if h.hasSuffix("^") { h.removeLast() }
        if h.hasSuffix("/") { h.removeLast() }
        return isDomain(h) ? h : nil
    }

    static func isDomain(_ d: String) -> Bool {
        guard !d.isEmpty, d.count <= 253, d.contains("."), !d.hasPrefix("."), !d.hasSuffix(".") else { return false }
        return d.allSatisfy { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "-" || $0 == "." }
    }

    /// The rules as WebKit's JSON.
    static func json(_ rules: [[String: Any]]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: rules, options: [.withoutEscapingSlashes]) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
