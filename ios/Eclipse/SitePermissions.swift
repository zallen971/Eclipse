import SwiftUI
import WebKit
import CoreLocation

// Site permissions: a site asks once for your location, camera or microphone, and Eclipse
// remembers the answer for that site (like the desktop app). Answers are kept on this device,
// not synced. A private session has its own, kept only while it's open.

enum PermissionKind: String, CaseIterable, Hashable {
    case geolocation, camera, microphone

    var name: String {
        switch self {
        case .geolocation: return "Location"
        case .camera: return "Camera"
        case .microphone: return "Microphone"
        }
    }
    /// "… wants to know your location"
    var askText: String {
        switch self {
        case .geolocation: return "know your location"
        case .camera: return "use your camera"
        case .microphone: return "use your microphone"
        }
    }
}

/// What you answered, per site: "https://www.google.com" → ["geolocation": "allow"].
@MainActor
final class SitePermissionStore: ObservableObject {
    static let shared = SitePermissionStore(persisted: true)

    @Published private(set) var answers: [String: [String: String]] = [:]
    private let persisted: Bool
    private static let key = "sitePermissions"

    init(persisted: Bool) {
        self.persisted = persisted
        if persisted, let data = UserDefaults.standard.data(forKey: Self.key),
           let saved = try? JSONDecoder().decode([String: [String: String]].self, from: data) {
            answers = saved
        }
    }

    /// true: allowed, false: blocked, nil: not answered yet.
    func answer(_ origin: String, _ kind: PermissionKind) -> Bool? {
        switch answers[origin]?[kind.rawValue] {
        case "allow": return true
        case "block": return false
        default: return nil
        }
    }

    /// nil forgets the answer (the site asks again).
    func set(_ origin: String, _ kind: PermissionKind, _ allow: Bool?) {
        var site = answers[origin] ?? [:]
        if let allow { site[kind.rawValue] = allow ? "allow" : "block" } else { site.removeValue(forKey: kind.rawValue) }
        if site.isEmpty { answers.removeValue(forKey: origin) } else { answers[origin] = site }
        save()
    }

    func clear() {
        answers = [:]
        save()
    }

    /// The kinds answered for a site, in a steady order.
    func kinds(for origin: String) -> [PermissionKind] {
        PermissionKind.allCases.filter { answers[origin]?[$0.rawValue] != nil }
    }

    private func save() {
        guard persisted, let data = try? JSONEncoder().encode(answers) else { return }
        UserDefaults.standard.set(data, forKey: Self.key)
    }
}

/// A site's question, waiting for your answer (shown as an alert on its tab).
struct PermissionAsk: Identifiable {
    let id = UUID()
    let origin: String
    let kinds: [PermissionKind]
    let reply: (Bool) -> Void

    var host: String { URL(string: origin)?.host ?? origin }
    var text: String { kinds.map(\.askText).joined(separator: " and ") }
}

extension WKSecurityOrigin {
    /// "https://www.google.com" (with ":port" when it isn't the usual one).
    var originString: String {
        port == 0 ? "\(`protocol`)://\(host)" : "\(`protocol`)://\(host):\(port)"
    }
}

// MARK: - Location

/// WebKit has no public way for an app to answer a site's location request, so it asks every time.
/// Instead, pages get a navigator.geolocation that asks Eclipse, which checks (or asks for) your
/// answer for that site and then uses iOS's location service. The site's address comes from WebKit
/// (the frame that sent the message), not from the page, so a page can't speak for another site.
@MainActor
final class GeolocationBridge: NSObject, WKScriptMessageHandler, CLLocationManagerDelegate {
    static let handlerName = "eclipseGeo"

    weak var tab: BrowserTab?
    private let manager = CLLocationManager()
    /// getCurrentPosition calls waiting for a position, and watchPosition calls still watching.
    private var oneShots: [Int] = []
    private var watches = Set<Int>()
    private var highAccuracy = false

    override init() {
        super.init()
        manager.delegate = self
    }

    /// The page left (or the tab closed): its calls are gone.
    func reset() {
        oneShots = []
        watches = []
        manager.stopUpdatingLocation()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String,
              let id = (body["id"] as? NSNumber)?.intValue else { return }
        let origin = message.frameInfo.securityOrigin.originString
        guard message.frameInfo.isMainFrame, origin.hasPrefix("http") else {
            if type != "clear" { fail(id, code: 1, "Location is only available to the page you’re on.") }
            return
        }
        switch type {
        case "state":
            let answer = tab?.permissionStore.answer(origin, .geolocation)
            call("window.__eclipseGeo && window.__eclipseGeo.state(id, s)",
                 ["id": id, "s": answer == true ? "granted" : answer == false ? "denied" : "prompt"])
        case "clear":
            watches.remove(id)
            stopIfIdle()
        case "get", "watch":
            let high = (body["high"] as? Bool) ?? false
            tab?.askPermission(origin: origin, kinds: [.geolocation]) { [weak self] allowed in
                guard let self else { return }
                guard allowed else { self.fail(id, code: 1, "User denied Geolocation"); return }
                self.call("window.__eclipseGeo && window.__eclipseGeo.started(id)", ["id": id])
                if type == "watch" { self.watches.insert(id) } else { self.oneShots.append(id) }
                if high { self.highAccuracy = true }
                self.start()
            }
        default:
            break
        }
    }

    private func start() {
        manager.desiredAccuracy = highAccuracy ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
        switch manager.authorizationStatus {
        case .notDetermined:
            manager.requestWhenInUseAuthorization() // continues in locationManagerDidChangeAuthorization
        case .denied, .restricted:
            failAll(code: 1, "Location is off for Eclipse. Turn it on in the Settings app › Eclipse › Location.")
        default:
            // A fresh enough position is answered at once.
            if let last = manager.location, last.timestamp.timeIntervalSinceNow > -30, !oneShots.isEmpty {
                deliver(last)
            }
            if !oneShots.isEmpty || !watches.isEmpty { manager.startUpdatingLocation() }
        }
    }

    private func stopIfIdle() {
        if oneShots.isEmpty && watches.isEmpty {
            manager.stopUpdatingLocation()
            highAccuracy = false
        }
    }

    private func deliver(_ loc: CLLocation) {
        var data: [String: Any] = [
            "ok": true,
            "lat": loc.coordinate.latitude, "lng": loc.coordinate.longitude,
            "acc": loc.horizontalAccuracy,
            "ts": (loc.timestamp.timeIntervalSince1970 * 1000).rounded(),
        ]
        if loc.verticalAccuracy >= 0 { data["alt"] = loc.altitude; data["altAcc"] = loc.verticalAccuracy }
        if loc.course >= 0 { data["heading"] = loc.course }
        if loc.speed >= 0 { data["speed"] = loc.speed }
        let ids = oneShots + Array(watches)
        oneShots = []
        for id in ids { call("window.__eclipseGeo && window.__eclipseGeo.done(id, d)", ["id": id, "d": data]) }
        stopIfIdle()
    }

    private func fail(_ id: Int, code: Int, _ message: String) {
        call("window.__eclipseGeo && window.__eclipseGeo.done(id, d)", ["id": id, "d": ["ok": false, "code": code, "message": message]])
    }

    private func failAll(code: Int, _ message: String) {
        let ids = oneShots + Array(watches)
        oneShots = []
        watches = []
        for id in ids { fail(id, code: code, message) }
        stopIfIdle()
    }

    private func call(_ js: String, _ arguments: [String: Any]) {
        tab?.webView.callAsyncJavaScript(js, arguments: arguments, in: nil, in: .page, completionHandler: nil)
    }

    // MARK: CLLocationManagerDelegate (called on the main thread: the manager was made there)

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let loc = locations.last else { return }
        MainActor.assumeIsolated { self.deliver(loc) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let code = (error as? CLError)?.code
        MainActor.assumeIsolated {
            if code == .locationUnknown { return } // still trying
            self.failAll(code: code == .denied ? 1 : 2, code == .denied ? "Location is off for Eclipse." : "Your location isn’t available right now.")
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            guard !self.oneShots.isEmpty || !self.watches.isEmpty else { return }
            if self.manager.authorizationStatus != .notDetermined { self.start() }
        }
    }

    /// Replaces navigator.geolocation (and the location answer of navigator.permissions.query) in
    /// the page with calls to Eclipse.
    static let script = """
    (() => {
      const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.eclipseGeo;
      if (!handler || !window.Geolocation) return;
      const post = (m) => handler.postMessage(m);
      const calls = new Map();
      let next = 1;
      const position = (d) => {
        const coords = { latitude: d.lat, longitude: d.lng, accuracy: d.acc,
          altitude: d.alt ?? null, altitudeAccuracy: d.altAcc ?? null, heading: d.heading ?? null, speed: d.speed ?? null };
        coords.toJSON = () => ({ ...coords });
        const p = { coords, timestamp: d.ts };
        p.toJSON = () => ({ coords: coords.toJSON(), timestamp: d.ts });
        return p;
      };
      const error = (code, message) => ({ code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
      window.__eclipseGeo = {
        started(id) {
          const c = calls.get(id);
          if (!c || c.watch || !(c.timeout >= 0) || !isFinite(c.timeout)) return;
          c.timer = setTimeout(() => { if (calls.delete(id) && c.err) c.err(error(3, 'Timeout expired')); }, c.timeout);
        },
        done(id, d) {
          const c = calls.get(id);
          if (!c) return;
          if (!c.watch || (!d.ok && d.code === 1)) { calls.delete(id); clearTimeout(c.timer); }
          try { if (d.ok) c.ok(position(d)); else if (c.err) c.err(error(d.code, d.message)); } catch (e) { setTimeout(() => { throw e; }); }
        },
        state(id, s) {
          const c = calls.get(id);
          calls.delete(id);
          if (c) c.ok(s);
        },
      };
      const begin = (ok, err, opts, watch) => {
        if (typeof ok !== 'function') throw new TypeError('A success callback is required');
        const id = next++;
        calls.set(id, { ok, err: typeof err === 'function' ? err : null, watch, timeout: opts && opts.timeout });
        post({ type: watch ? 'watch' : 'get', id, high: !!(opts && opts.enableHighAccuracy) });
        return id;
      };
      Geolocation.prototype.getCurrentPosition = function (ok, err, opts) { begin(ok, err, opts, false); };
      Geolocation.prototype.watchPosition = function (ok, err, opts) { return begin(ok, err, opts, true); };
      Geolocation.prototype.clearWatch = function (id) { if (calls.delete(id)) post({ type: 'clear', id }); };
      if (navigator.permissions && navigator.permissions.query) {
        const query = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = (d) => {
          if (!d || d.name !== 'geolocation') return query(d);
          return new Promise((resolve) => {
            const id = next++;
            calls.set(id, { ok: (state) => resolve({ name: 'geolocation', state, onchange: null,
              addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }) });
            post({ type: 'state', id });
          });
        };
      }
    })();
    """
}

// MARK: - Settings › Site Permissions

struct SitePermissionsView: View {
    @ObservedObject var store: SitePermissionStore

    private var origins: [String] {
        store.answers.keys.sorted { host($0).localizedStandardCompare(host($1)) == .orderedAscending }
    }

    var body: some View {
        Form {
            if store.answers.isEmpty {
                Section {
                    Text("No sites yet")
                        .foregroundStyle(.secondary)
                } footer: {
                    Text("When a site asks to use your location, camera or microphone, \(BrowserSettings.appName) asks you once and remembers your answer for that site. Your answers are listed here.")
                }
            } else {
                ForEach(origins, id: \.self) { origin in
                    Section(host(origin)) {
                        ForEach(store.kinds(for: origin), id: \.self) { kind in
                            Picker(kind.name, selection: Binding(
                                get: { store.answer(origin, kind) ?? false },
                                set: { store.set(origin, kind, $0) }
                            )) {
                                Text("Allowed").tag(true)
                                Text("Blocked").tag(false)
                            }
                            .swipeActions {
                                Button("Forget", role: .destructive) { store.set(origin, kind, nil) }
                            }
                        }
                    }
                }
                Section {
                    Button("Forget All", role: .destructive) { store.clear() }
                } footer: {
                    Text("Swipe left on one to forget it: the site asks again next time. Kept on this device; not synced.")
                }
            }
        }
        .navigationTitle("Site Permissions")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func host(_ origin: String) -> String { URL(string: origin)?.host ?? origin }
}
