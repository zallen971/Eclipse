// Test for ios/Eclipse/FilterLists.swift, run on a Mac (CI: .github/workflows/build-ios.yml):
//   swiftc -O ios/Eclipse/FilterLists.swift ios/Tests/FilterLists/main.swift -framework WebKit -o fltest && ./fltest
// 1. Converts sample rules and checks the results, and that the address patterns match what they
//    should (with NSRegularExpression, which reads WebKit's subset the same way).
// 2. Downloads the real lists, converts them, and compiles them with WebKit, as the app does.
// 3. Loads pages in a real WKWebView with those rules: a tracker is blocked, an ordinary request
//    isn't, opening a tracker's site yourself still works, and a site's hiding rule hides.
import AppKit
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
    var compiledLists: [WKContentRuleList] = []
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
        if let result { compiledLists.append(result) }
        check("WebKit compiles the \(name) (\(rules.count) rules)", result != nil,
              failure.map { "\($0)" } ?? String(format: "%.1fs, %d KB of JSON", Date().timeIntervalSince(t), json.utf8.count / 1024))
    }
    if compiledLists.count == named.count { browse(with: compiledLists, hiding: converted.cosmetic) }
}

// --- 3. In a web view ---
final class Loader: NSObject, WKNavigationDelegate {
    var finished = false
    var failure: Error?
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { finished = true }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failure = e; finished = true }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failure = e; finished = true }
}

func browse(with lists: [WKContentRuleList], hiding: [[String: Any]]) {
    _ = NSApplication.shared
    let config = WKWebViewConfiguration()
    for l in lists { config.userContentController.add(l) }
    let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
    let loader = Loader()
    web.navigationDelegate = loader

    func load(_ go: () -> Void) -> Error? {
        loader.finished = false; loader.failure = nil
        go()
        spin(until: { loader.finished }, timeout: 60)
        return loader.failure
    }
    func js(_ code: String) -> Any? {
        var done = false
        var value: Any?
        web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
            if case .success(let v) = result { value = v }
            done = true
        }
        spin(until: { done }, timeout: 60)
        return value
    }
    // Whether a request from the page gets through (no-cors: any answer counts).
    let tryFetch = "try { await fetch(url, { mode: 'no-cors', cache: 'no-store' }); return 'loaded'; } catch (e) { return 'blocked'; }"
    func fetchFrom(_ url: String) -> String { (js("const url = \"\(url)\";\n" + tryFetch) as? String) ?? "no answer" }

    _ = load { web.loadHTMLString("<p>test</p>", baseURL: URL(string: "https://example.com/")!) }
    let tracker = fetchFrom("https://www.google-analytics.com/analytics.js")
    check("a tracker is blocked", tracker == "blocked", tracker)
    let ordinary = fetchFrom("https://www.apple.com/robots.txt")
    check("an ordinary request isn't", ordinary == "loaded", ordinary)

    let opened = load { web.load(URLRequest(url: URL(string: "https://www.google-analytics.com/")!)) }
    check("opening a tracker's site yourself still works", opened == nil, opened.map { "\($0)" } ?? (web.url?.absoluteString ?? ""))

    // Sites' hiding rules with a plain class name: make that element on that site, and look.
    let simple = hiding.filter { r in
        let sel = ((r["action"] as? [String: Any])?["selector"] as? String) ?? ""
        return sel.hasPrefix(".") && sel.count > 3 && sel.dropFirst().allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
    }
    var hidden = 0, tried = 0
    for r in simple.prefix(200).enumerated().filter({ $0.offset % 40 == 0 }).map(\.element) {
        guard let sel = (r["action"] as? [String: Any])?["selector"] as? String,
              let site = (trig(r)["if-domain"] as? [String])?.first?.dropFirst() else { continue }
        let cls = String(sel.dropFirst())
        _ = load { web.loadHTMLString("<div class=\"\(cls)\">ad</div><div class=\"keep\">text</div>", baseURL: URL(string: "https://\(site)/")!) }
        let shown = js("await new Promise(r => setTimeout(r, 300)); return getComputedStyle(document.querySelector('.\(cls)')).display + ',' + getComputedStyle(document.querySelector('.keep')).display") as? String
        tried += 1
        if shown == "none,block" { hidden += 1 }
        print("      \(sel) on \(site): \(shown ?? "no answer")")
    }
    check("sites' hiding rules hide", tried > 0 && hidden == tried, "\(hidden) of \(tried)")
    hidingDiagnostics()
    matrixDiagnostics()
}

// Site × class name × whether the element is in the page as loaded or added after.
func matrixDiagnostics() {
    for site in ["example.com", "gulfnews.com"] {
        for cls in ["ifdomain", "-U-T1", "Ads", "adv"] {
            let rule: [String: Any] = ["trigger": ["url-filter": ".*", "if-domain": ["*" + site]], "action": ["type": "css-display-none", "selector": "." + cls]]
            var done = false
            var list: WKContentRuleList?
            WKContentRuleListStore.default()!.compileContentRuleList(forIdentifier: "diag3", encodedContentRuleList: FilterLists.json([rule])!) { l, _ in list = l; done = true }
            spin(until: { done }, timeout: 60)
            guard let list else { print("DIAG3 didn't compile"); continue }
            let config = WKWebViewConfiguration()
            config.userContentController.add(list)
            let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
            let loader = Loader()
            web.navigationDelegate = loader
            web.loadHTMLString("<div id=\"initial\" class=\"\(cls)\">ad</div>", baseURL: URL(string: "https://\(site)/")!)
            spin(until: { loader.finished }, timeout: 60)
            var out: Any?
            var fin = false
            let code = "const d = document.createElement('div'); d.id = 'added'; d.className = cls; document.body.appendChild(d); await new Promise(r => setTimeout(r, 300)); return 'initial=' + getComputedStyle(document.getElementById('initial')).display + ' added=' + getComputedStyle(document.getElementById('added')).display + ' sheets=' + document.styleSheets.length;"
            web.callAsyncJavaScript(code, arguments: ["cls": cls], in: nil, in: .page) { r in
                switch r { case .success(let v): out = v; case .failure(let e): out = "\(e)" }
                fin = true
            }
            spin(until: { fin }, timeout: 30)
            print("DIAG3 \(site) .\(cls): \(out ?? "no answer")")
        }
    }
}

// For one site: its rule alone, all of that site's rules, and the whole hiding list without the address lists.
func siteDiagnostics(hiding: [[String: Any]], site: String, cls: String) {
    let mine = hiding.filter { ((trig($0)["if-domain"] as? [String]) ?? []).contains("*" + site) }
    print("DIAG \(site) has \(mine.count) hiding rules:")
    for r in mine { print("DIAG   \(((r["action"] as? [String: Any])?["selector"] as? String) ?? "")") }
    let one = mine.filter { ((($0["action"] as? [String: Any])?["selector"] as? String) ?? "") == "." + cls }
    let anchor: [String: Any] = ["trigger": ["url-filter": ".*"], "action": ["type": "css-display-none", "selector": "eclipse-unused-element"]]
    let handmade: [String: Any] = ["trigger": ["url-filter": ".*", "if-domain": ["*" + site]], "action": ["type": "css-display-none", "selector": "." + cls]]
    for (label, rules) in [("its rule alone", one), ("handmade rule alone", [handmade]), ("anchor + its rule", [anchor] + one),
                           ("its rule + anchor", one + [anchor]), ("anchor + whole hiding list", [anchor] + hiding)] {
        var done = false
        var list: WKContentRuleList?
        WKContentRuleListStore.default()!.compileContentRuleList(forIdentifier: "diag2", encodedContentRuleList: FilterLists.json(rules)!) { l, _ in list = l; done = true }
        spin(until: { done }, timeout: 120)
        guard let list else { print("DIAG \(label): didn't compile"); continue }
        let config = WKWebViewConfiguration()
        config.userContentController.add(list)
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
        let loader = Loader()
        web.navigationDelegate = loader
        web.loadHTMLString("<div class=\"\(cls)\">ad</div>", baseURL: URL(string: "https://\(site)/")!)
        spin(until: { loader.finished }, timeout: 60)
        var out: Any?
        var fin = false
        web.callAsyncJavaScript("await new Promise(r => setTimeout(r, 300)); return getComputedStyle(document.querySelector('.\(cls)')).display", arguments: [:], in: nil, in: .page) { r in if case .success(let v) = r { out = v }; fin = true }
        spin(until: { fin }, timeout: 30)
        print("DIAG \(label) (\(rules.count)): \(out ?? "no answer")")
    }
}

// Which kinds of hiding rule WebKit applies, on a page from loadHTMLString and on a real page.
func hidingDiagnostics() {
    let rules = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"css-display-none","selector":".everywhere"}},
     {"trigger":{"url-filter":".*","if-domain":["*example.com"]},"action":{"type":"css-display-none","selector":".ifdomain"}},
     {"trigger":{"url-filter":"example\\\\.com"},"action":{"type":"css-display-none","selector":".byurl"}},
     {"trigger":{"url-filter":".*","if-top-url":["https://example.com"]},"action":{"type":"css-display-none","selector":".bytopurl"}}]
    """
    var done = false
    var list: WKContentRuleList?
    var err: Error?
    WKContentRuleListStore.default()!.compileContentRuleList(forIdentifier: "diag", encodedContentRuleList: rules) { l, e in list = l; err = e; done = true }
    spin(until: { done }, timeout: 60)
    guard let list else { print("DIAG compile failed: \(String(describing: err))"); return }
    let config = WKWebViewConfiguration()
    config.userContentController.add(list)
    let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
    let loader = Loader()
    web.navigationDelegate = loader
    let probe = "for (const c of ['everywhere','ifdomain','byurl','bytopurl','none']) { const d = document.createElement('div'); d.className = c; document.body.appendChild(d); } await new Promise(r => setTimeout(r, 300)); return ['everywhere','ifdomain','byurl','bytopurl','none'].map(c => c + '=' + getComputedStyle(document.querySelector('.' + c)).display).join(' ');"
    for (label, go) in [("loadHTMLString https://example.com/", { _ = web.loadHTMLString("<body></body>", baseURL: URL(string: "https://example.com/")!) }),
                        ("real https://example.com/", { _ = web.load(URLRequest(url: URL(string: "https://example.com/")!)) })] as [(String, () -> Void)] {
        loader.finished = false; loader.failure = nil
        go()
        spin(until: { loader.finished }, timeout: 60)
        var out: Any?
        var fin = false
        web.callAsyncJavaScript(probe, arguments: [:], in: nil, in: .page) { r in if case .success(let v) = r { out = v }; fin = true }
        spin(until: { fin }, timeout: 30)
        print("DIAG \(label): \(out ?? "no answer") \(loader.failure.map { "\($0)" } ?? "")")
    }
}

print(failures == 0 ? "ALL PASSED" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
