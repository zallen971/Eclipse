// Test for ios/Eclipse/FilterLists.swift, run on a Mac (CI: .github/workflows/build-ios.yml):
//   swiftc -O ios/Eclipse/FilterLists.swift ios/Tests/FilterLists/main.swift -framework WebKit -o fltest && ./fltest
// 1. Converts sample rules and checks the results, and that the address patterns match what they
//    should (with NSRegularExpression, which reads WebKit's subset the same way).
// 2. Downloads the real lists, converts them, and compiles them with WebKit, as the app does.
import Foundation
import WebKit

var failures = 0
func check(_ label: String, _ ok: Bool, _ extra: String = "") {
    print("\(ok ? "PASS" : "FAIL")  \(label)\(extra.isEmpty ? "" : "  — " + extra)")
    if !ok { failures += 1 }
}
func matches(_ filter: String, _ url: String) -> Bool {
    guard let re = try? NSRegularExpression(pattern: filter, options: [.caseInsensitive]) else { return false }
    return re.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)) != nil
}
func trig(_ r: [String: Any]) -> [String: Any] { r["trigger"] as? [String: Any] ?? [:] }
func action(_ r: [String: Any]) -> String { (r["action"] as? [String: Any])?["type"] as? String ?? "" }

// --- 1. Samples ---
let host = FilterLists.urlFilter("||doubleclick.net^")!
check("host rule: the site", matches(host, "https://doubleclick.net/x"), host)
check("host rule: a subdomain", matches(host, "https://ad.doubleclick.net/pagead/x.js"))
check("host rule: with a port", matches(host, "https://doubleclick.net:8080/x"))
check("host rule: not another site ending the same", !matches(host, "https://notdoubleclick.net/x"))
check("host rule: not a longer name", !matches(host, "https://doubleclick.network/x"))
check("host rule: not in another site's path", !matches(host, "https://example.com/doubleclick.net/x"))

let path = FilterLists.urlFilter("/adserver/*/banner.")!
check("path rule matches", matches(path, "https://example.com/adserver/123/banner.gif"), path)
check("path rule doesn't match others", !matches(path, "https://example.com/server/123/banner.gif"))

let tail = FilterLists.urlFilter("/ads.js^")!
check("trailing ^ after a path also matches at the end", matches(tail, "https://example.com/ads.js"), tail)
check("…and before a query", matches(tail, "https://example.com/ads.js?v=1"))

let anchored = FilterLists.urlFilter("|https://ads.")!
check("| anchors to the start", matches(anchored, "https://ads.example.com/") && !matches(anchored, "https://x.com/?u=https://ads.x"), anchored)

check("regular-expression rules are skipped", FilterLists.networkRules("/banner[0-9]+/") == nil)
for rule in ["||example.com^$csp=script-src 'none'", "||example.com^$redirect=noopjs", "||example.com^$removeparam=utm",
             "||example.com^$script,redirect-rule=noop.js"] {
    check("unsupported option skipped: \(rule)", FilterLists.networkRules(rule) == nil)
}
let pathOnly = FilterLists.networkRules("/banner/ad.") ?? []
check("no type, no site: one rule, not frames", pathOnly.count == 1
      && !((trig(pathOnly.first ?? [:])["resource-type"] as? [String]) ?? ["document"]).contains("document"))
check("very short patterns are skipped", FilterLists.networkRules("ad") == nil && FilterLists.networkRules("*") == nil)
check("blocking a whole page is skipped", FilterLists.networkRules("||example.com^$document") == nil)

let plain = FilterLists.networkRules("||ads.example^") ?? []
check("no type: two rules (frames separately)", plain.count == 2, "\(plain.count)")
check("…the first never blocks the page you open", !((trig(plain.first ?? [:])["resource-type"] as? [String]) ?? ["document"]).contains("document"))
check("…the second only frames in a page", (trig(plain.last ?? [:])["load-context"] as? [String]) == ["child-frame"]
      && (trig(plain.last ?? [:])["resource-type"] as? [String]) == ["document"])

let typed = FilterLists.networkRules("||tracker.example^$script,third-party") ?? []
check("types and third-party", typed.count == 1 && (trig(typed[0])["resource-type"] as? [String]) == ["script"]
      && (trig(typed[0])["load-type"] as? [String]) == ["third-party"])

let onSites = FilterLists.networkRules("/ad.js$domain=a.com|b.org") ?? []
check("domain= becomes if-domain", (trig(onSites.first ?? [:])["if-domain"] as? [String]) == ["*a.com", "*b.org"])
check("domain= with both kinds is skipped", FilterLists.networkRules("/ad.js$domain=a.com|~b.a.com") == nil)

let exc = FilterLists.networkRules("@@||example.com/ads.js$script") ?? []
check("exception", exc.count == 1 && action(exc[0]) == "ignore-previous-rules")
let site = FilterLists.networkRules("@@||example.com^$document") ?? []
check("whole-site exception", site.count == 1 && (trig(site[0])["if-domain"] as? [String]) == ["*example.com"]
      && trig(site[0])["url-filter"] as? String == ".*")

let sample = FilterLists.convert(["""
! comment
[Adblock Plus 2.0]
||ads.example^
||ads.example^
@@||ads.example/ok.js
example.com,example.org##.ad-banner
example.net##.ad-banner
other.com#@#.ad-banner
##.generic-ad
example.com##div:has(> .ad)
example.com#?#.x:-abp-contains(ad)
"""])
let net = sample.networkLists.flatMap { $0 }.map(action)
check("exceptions come after blocks (and duplicate lines count once)", net == ["block", "block", "ignore-previous-rules"], "\(net)")
check("hiding rules for named sites only", sample.cosmetic.count == 1, "\(sample.cosmetic.count)")
check("…one rule per selector, all its sites", (trig(sample.cosmetic.first ?? [:])["if-domain"] as? [String]) == ["*example.com", "*example.net", "*example.org"])

// --- 2. The real lists, compiled by WebKit ---
func spin(until done: () -> Bool, timeout: TimeInterval) {
    let end = Date().addingTimeInterval(timeout)
    while !done() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
}

var texts: [String] = []
for source in FilterLists.sources {
    guard let data = try? Data(contentsOf: source), let text = String(data: data, encoding: .utf8) else {
        check("download \(source.lastPathComponent)", false); continue
    }
    check("download \(source.lastPathComponent)", true, "\(text.split(whereSeparator: \.isNewline).count) lines")
    texts.append(text)
}
if texts.count == FilterLists.sources.count {
    var t = Date()
    let converted = FilterLists.convert(texts)
    let lists = converted.networkLists
    print(String(format: "      converted in %.1fs: %d block rules, %d exceptions (in %d lists), %d hiding rules, %d skipped",
                 Date().timeIntervalSince(t), converted.blocks.count, converted.exceptions.count, lists.count,
                 converted.cosmetic.count, converted.skipped))
    check("plenty of address rules", converted.blocks.count > 10_000 && converted.exceptions.count > 100)
    check("each list within WebKit's limit", lists.allSatisfy { $0.count <= FilterLists.maxRules }, lists.map { "\($0.count)" }.joined(separator: ", "))
    check("every block rule is in a list", lists.reduce(0) { $0 + $1.count } == converted.blocks.count + lists.count * converted.exceptions.count)
    check("every list ends with all the exceptions", lists.allSatisfy { $0.suffix(converted.exceptions.count).allSatisfy { action($0) == "ignore-previous-rules" } })
    check("hiding rules within WebKit's limit", converted.cosmetic.count > 1_000 && converted.cosmetic.count <= FilterLists.maxRules)

    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("fltest-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let store = WKContentRuleListStore(url: dir)!
    let named = lists.enumerated().map { ("address list \($0.offset + 1)", $0.element) } + [("hiding", converted.cosmetic)]
    for (name, rules) in named {
        guard let json = FilterLists.json(rules) else { check("\(name) as JSON", false); continue }
        var done = false
        var result: WKContentRuleList?
        var failure: Error?
        t = Date()
        store.compileContentRuleList(forIdentifier: "test-\(name.replacingOccurrences(of: " ", with: "-"))", encodedContentRuleList: json) { list, error in
            result = list; failure = error; done = true
        }
        spin(until: { done }, timeout: 600)
        check("WebKit compiles the \(name) (\(rules.count) rules)", result != nil,
              failure.map { "\($0)" } ?? String(format: "%.1fs, %d KB of JSON", Date().timeIntervalSince(t), json.utf8.count / 1024))
    }
}

print(failures == 0 ? "ALL PASSED" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
