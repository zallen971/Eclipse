import SwiftUI
import WebKit
import QuickLook

// The floating dock, iOS version. There are no toolbars: the page fills the screen and the
// browser is a capsule floating near the bottom. It has four modes, like the desktop app:
//   rest    a short line above the home indicator (you're reading: scrolling down rests it)
//   bottom  the full capsule (scroll up, tap the line, or open a page to wake it)
//   center  on a new tab, the capsule sits in the middle as the search field
//   hidden  while you type into the page (the keyboard needs the room)
// Panels (suggestions, the tab spread, the library) rise above the capsule, or drop below
// it when the capsule is in the middle.
// On iPhone Duo the dock moves to the side of the outer display, and of the inner display in
// landscape, like the system bars there, and keeps out of the fold (see DockPlacement in Fold.swift).
// When the system's side column (status bar, Dynamic Island) has room, the dock sits in it, below
// the status bar, and stays out (it no longer covers the page). Typing an address still uses the
// horizontal capsule above the keyboard.
// The status bar's area, and that column, take the page's color.

struct ContentView: View {
    @StateObject private var model = BrowserModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if let tab = model.active {
                BrowserScreen(model: model, tab: tab, downloads: model.downloads)
            }
        }
        // Sync when you come back to the app, and before it goes to the background.
        .onChange(of: scenePhase, initial: true) { _, phase in
            switch phase {
            case .active:
                model.sync.appBecameActive()
                ContentBlocker.shared.updateIfNeeded() // the lists are refreshed every few days
            case .background:
                model.saveTabs() // the app may be closed while it's away
                model.sync.appWentToBackground()
            default: break
            }
        }
    }
}

enum DockMode { case rest, bottom, center, hidden }
enum DockPanel: Equatable { case spread, library }
enum DockField: Hashable { case address, bookmarkSearch, historySearch }
enum LibraryTab: Hashable { case bookmarks, history, downloads }
/// The Settings sheet, opened at its start or straight at one page.
struct SettingsSheet: Identifiable {
    let id = UUID()
    let startAt: SettingsPage?
}

/// Sizes, matched to the desktop dock.
enum DockMetrics {
    static let capsuleHeight: CGFloat = 50
    static let centerHeight: CGFloat = 56
    static let maxWidth: CGFloat = 560
    static let centerAt: CGFloat = 0.30     // new tab: the capsule's position, as a fraction of the height
    static let panelGap: CGFloat = 10
}

struct BrowserScreen: View {
    @ObservedObject var model: BrowserModel
    @ObservedObject var tab: BrowserTab
    @ObservedObject var downloads: DownloadStore

    @FocusState private var focus: DockField?
    @State private var addressText = ""
    @State private var suggestions: [Suggestion] = []
    @State private var panel: DockPanel?
    @State private var libraryTab: LibraryTab = .bookmarks
    @State private var keyboardOverlap: CGFloat = 0
    @State private var previewURL: URL?
    @State private var settingsPage: SettingsSheet?
    @State private var ringVisible = false
    /// Search was tapped in the side dock: show the horizontal capsule so its field can take the cursor.
    @State private var typingFromSide = false
    /// The whole display (iPhone Duo's side column is outside this view).
    @State private var screen = ScreenInfo()
    @Environment(\.colorScheme) private var colorScheme

    private var editing: Bool { focus == .address }

    private var mode: DockMode {
        if keyboardOverlap > 0 && focus == nil { return .hidden } // typing into the page
        if tab.isStartPage { return .center }
        if editing || panel != nil || model.dockAwake || tab.error != nil { return .bottom }
        return .rest
    }

    private var siteColor: Color { DockColors.usable(tab.themeColor, dark: colorScheme == .dark) }
    private var showSuggestions: Bool { editing && !addressText.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        GeometryReader { geo in
            let place = DockPlacement(geo, screen: screen)
            // In the system's column the dock covers nothing, so it doesn't rest.
            let m = place.inColumn && mode == .rest ? .bottom : mode
            let centerY = geo.size.height * DockMetrics.centerAt
            ZStack {
                page(topInset: centerY + DockMetrics.centerHeight + 28, bottomInset: geo.safeAreaInsets.bottom)

                // Tap outside an open panel to close it.
                if panel != nil {
                    Color.black.opacity(colorScheme == .dark ? 0.3 : 0.08)
                        .ignoresSafeArea()
                        .onTapGesture { withAnimation(.snappy) { panel = nil } }
                        .transition(.opacity)
                }

                switch m {
                case .center: centerDock(geo: geo, centerY: centerY, place: place)
                case .bottom:
                    if let edge = place.edge, !editing, !typingFromSide {
                        sideDock(geo: geo, place: place, edge: edge)
                    } else {
                        bottomDock(geo: geo, place: place)
                    }
                case .rest:
                    if let edge = place.edge {
                        sideRestLine(place: place, edge: edge)
                    } else {
                        restLine(place: place)
                    }
                case .hidden: EmptyView()
                }
            }
            .animation(.snappy(duration: 0.34), value: m)
            .animation(.snappy(duration: 0.34), value: place)
            .animation(.snappy(duration: 0.25), value: panel)
            .animation(.snappy(duration: 0.25), value: editing)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
                guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
                let screenBottom = geo.frame(in: .global).maxY + geo.safeAreaInsets.bottom
                withAnimation(.easeOut(duration: 0.25)) { keyboardOverlap = max(0, screenBottom - frame.minY) }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                withAnimation(.easeOut(duration: 0.25)) { keyboardOverlap = 0 }
            }
        }
        .ignoresSafeArea(.keyboard) // the dock moves above the keyboard itself, only when it should
        .background(pageBackground.ignoresSafeArea())
        .background(ScreenReader(info: $screen))
        .onChange(of: statusBarStyle, initial: true) { _, style in StatusBar.set(style) }
        .onChange(of: focus) { _, newValue in
            if newValue == .address {
                panel = nil
                addressText = tab.url?.absoluteString ?? ""
                suggestions = []
                // Select the address so typing replaces it.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                    UIApplication.shared.sendAction(#selector(UIResponder.selectAll(_:)), to: nil, from: nil, for: nil)
                }
            } else {
                addressText = tab.url?.absoluteString ?? ""
                typingFromSide = false
            }
        }
        .onChange(of: addressText) { _, text in
            if editing { suggestions = model.suggest(text) }
        }
        .onChange(of: model.activeID) { _, _ in
            panel = nil
            // A fresh new tab: put the cursor in the search field, like a desktop browser.
            if model.active?.isStartPage == true {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    if model.active?.isStartPage == true { focus = .address }
                }
            }
        }
        .onChange(of: downloads.activeCount) { old, new in
            if new > old { ringVisible = true; model.wakeDock() }
            if new == 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
                    if downloads.activeCount == 0 { withAnimation { ringVisible = false } }
                }
            }
        }
        .sensoryFeedback(.selection, trigger: model.activeID)
        .quickLookPreview($previewURL)
        .sheet(item: $settingsPage) { sheet in
            SettingsView(model: model, sync: model.sync, startAt: sheet.startAt)
        }
        // A site asking for your location, camera or microphone (once; the answer is remembered).
        .alert(tab.permissionAsks.first.map { "“\($0.host)” wants to \($0.text)" } ?? "",
               isPresented: Binding(get: { tab.permissionAsks.first != nil && settingsPage == nil }, set: { _ in }),
               presenting: tab.permissionAsks.first) { ask in
            Button("Block", role: .cancel) { tab.answerPermission(ask, allow: false) }
            Button("Allow") { tab.answerPermission(ask, allow: true) }
        } message: { _ in
            Text(model.isPrivate
                 ? "Your answer is kept until you leave private browsing."
                 : "Your answer is remembered for this site. Change it in Settings › Site Permissions.")
        }
    }

    // MARK: The page

    /// The color of the status bar's area (and iPhone Duo's side column): the site's color, or else
    /// the page's own background. nil: the start page or an error, which use the window color.
    private var barColor: UIColor? {
        if tab.isStartPage || tab.error != nil { return nil }
        return tab.themeColor ?? tab.pageColor
    }

    private var pageBackground: Color {
        barColor.map { Color(uiColor: $0) } ?? DockColors.window
    }

    /// Status bar text that shows up on that color.
    private var statusBarStyle: UIStatusBarStyle {
        guard let barColor, let dark = DockColors.isDark(barColor) else { return .default }
        return dark ? .lightContent : .darkContent
    }

    private func page(topInset: CGFloat, bottomInset: CGFloat) -> some View {
        ZStack {
            WebViewContainer(webView: tab.webView)
            if tab.isStartPage { StartPage(model: model, topInset: topInset) }
            if let error = tab.error {
                ErrorPage(site: tab.failedURL?.siteName ?? "this page", message: error, retry: tab.reload)
            }
        }
        .ignoresSafeArea(.container, edges: .bottom) // pages run under the dock, to the screen's edge
    }

    // MARK: Dock layouts

    /// The capsule's width in the room it has (the whole width, or one side of a fold).
    private func capsuleWidth(_ room: ClosedRange<CGFloat>, center: Bool = false) -> CGFloat {
        max(0, min(room.upperBound - room.lowerBound - (center ? 32 : 24), center ? 600 : DockMetrics.maxWidth))
    }

    private func bottomDock(geo: GeometryProxy, place: DockPlacement) -> some View {
        // While you type in the dock, it rides on top of the keyboard.
        let lift = focus != nil && keyboardOverlap > 0 ? keyboardOverlap - geo.safeAreaInsets.bottom : 0
        let bottomPad = max(8, lift + 8)
        var room = geo.size.height - bottomPad - DockMetrics.capsuleHeight - DockMetrics.panelGap - 16
        if let foldBottom = place.foldBottom {
            // Folded like a laptop: panels stop below the fold.
            room = min(room, geo.size.height - bottomPad - DockMetrics.capsuleHeight - DockMetrics.panelGap - foldBottom - 8)
        }
        return VStack(spacing: DockMetrics.panelGap) {
            Spacer(minLength: 0)
            panelView(room: room, width: capsuleWidth(place.across), below: false)
            capsule(width: capsuleWidth(place.across), center: false)
        }
        .padding(.bottom, bottomPad)
        .within(place.across)
        .transition(.asymmetric(insertion: .opacity.combined(with: .scale(scale: 0.6, anchor: .bottom)),
                                removal: .opacity.combined(with: .scale(scale: 0.4, anchor: .bottom))))
    }

    private func centerDock(geo: GeometryProxy, centerY: CGFloat, place: DockPlacement) -> some View {
        let top = max(12, centerY - DockMetrics.centerHeight / 2)
        let keyboardTop = geo.size.height + geo.safeAreaInsets.bottom - keyboardOverlap
        var bottom = min(geo.size.height, keyboardTop)
        if let foldTop = place.foldTop, foldTop > top + DockMetrics.centerHeight { bottom = min(bottom, foldTop) } // panels stop at a fold
        let room = max(120, bottom - top - DockMetrics.centerHeight - DockMetrics.panelGap - 12)
        return VStack(spacing: DockMetrics.panelGap) {
            capsule(width: capsuleWidth(place.across, center: true), center: true)
            panelView(room: room, width: capsuleWidth(place.across, center: true), below: true)
            Spacer(minLength: 0)
        }
        .padding(.top, top)
        .within(place.across)
        .transition(.opacity)
    }

    /// On the side (iPhone Duo): the capsule stands upright on one edge, its panels open beside it.
    private func sideDock(geo: GeometryProxy, place: DockPlacement, edge: HorizontalEdge) -> some View {
        let leading = edge == .leading
        let keyboardTop = geo.size.height + geo.safeAreaInsets.bottom - keyboardOverlap
        let room = min(place.along.upperBound, keyboardTop - 8) - place.along.lowerBound - 16
        let panelWidth = max(200, min(place.sideRoom - DockMetrics.capsuleHeight - DockMetrics.panelGap - 30, DockMetrics.maxWidth))
        // In the system's column: centered in it, just past this view's edge.
        let intoColumn = place.inColumn ? (place.column + DockMetrics.capsuleHeight) / 2 : 0
        return HStack(spacing: DockMetrics.panelGap) {
            if leading { sideCapsule(edge: edge) }
            panelView(room: room, width: panelWidth, below: false, edge: edge)
            if !leading { sideCapsule(edge: edge) }
        }
        .padding(leading ? .leading : .trailing, place.inColumn ? 0 : 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: leading ? .leading : .trailing)
        .offset(x: leading ? -intoColumn : intoColumn)
        .alongside(place.along)
        .transition(.asymmetric(insertion: .opacity.combined(with: .scale(scale: 0.6, anchor: leading ? .leading : .trailing)),
                                removal: .opacity.combined(with: .scale(scale: 0.4, anchor: leading ? .leading : .trailing))))
    }

    /// At rest on the side: an upright line on the dock's edge. Tap it or swipe on it to wake the dock.
    private func sideRestLine(place: DockPlacement, edge: HorizontalEdge) -> some View {
        ZStack(alignment: .top) {
            Capsule().fill(DockColors.rest)
            if tab.isLoading {
                Capsule().fill(siteColor).frame(height: max(10, 110 * tab.progress))
                    .animation(.easeOut(duration: 0.2), value: tab.progress)
            }
        }
        .frame(width: 5, height: 110)
        .overlay(Capsule().stroke(DockColors.restRim, lineWidth: 1))
        .frame(width: 30, height: 200)
        .contentShape(Rectangle())
        .onTapGesture { model.wakeDock() }
        .gesture(DragGesture(minimumDistance: 10).onEnded { v in if abs(v.translation.width) > 10 { model.wakeDock() } })
        .accessibilityElement()
        .accessibilityLabel("Show browser controls")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { model.wakeDock() }
        .padding(edge == .leading ? .leading : .trailing, 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: edge == .leading ? .leading : .trailing)
        .alongside(place.along)
        .transition(.opacity)
    }

    /// At rest: a short line, like a handle. Tap it or swipe up on it to wake the dock.
    private func restLine(place: DockPlacement) -> some View {
        VStack {
            Spacer()
            ZStack(alignment: .leading) {
                Capsule().fill(DockColors.rest)
                if tab.isLoading {
                    Capsule().fill(siteColor).frame(width: max(10, 110 * tab.progress))
                        .animation(.easeOut(duration: 0.2), value: tab.progress)
                }
            }
            .frame(width: 110, height: 5)
            .overlay(Capsule().stroke(DockColors.restRim, lineWidth: 1))
            .frame(width: 200, height: 30)
            .contentShape(Rectangle())
            .onTapGesture { model.wakeDock() }
            .gesture(DragGesture(minimumDistance: 10).onEnded { v in if v.translation.height < -10 { model.wakeDock() } })
            .accessibilityElement()
            .accessibilityLabel("Show browser controls")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { model.wakeDock() }
        }
        .padding(.bottom, 2)
        .within(place.across)
        .transition(.opacity)
    }

    // MARK: The capsule

    private func capsule(width: CGFloat, center: Bool) -> some View {
        HStack(spacing: 2) {
            if !editing && !center {
                DockIconButton(systemName: "chevron.backward", label: "Back") { tab.webView.goBack() }
                    .disabled(!tab.canGoBack)
            }
            if editing {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(DockColors.muted)
                    .padding(.leading, 8)
            }
            addressField
            if editing {
                if !addressText.isEmpty {
                    Button { addressText = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(DockColors.muted)
                    }
                    .accessibilityLabel("Clear")
                }
                Button("Cancel") { focus = nil }
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(DockColors.ink)
                    .padding(.horizontal, 10)
            } else {
                if !center, let url = tab.url, ["http", "https"].contains(url.scheme ?? "") {
                    let on = model.isBookmarked(url)
                    DockIconButton(systemName: on ? "star.fill" : "star", label: on ? "Remove bookmark" : "Bookmark this page",
                                   tint: on ? siteColor : DockColors.ink) { model.toggleBookmark(for: tab) }
                }
                if ringVisible {
                    DownloadRing(downloads: downloads, color: siteColor) { openPanel(.library, tab: .downloads) }
                }
                if model.isPrivate { PrivateBadge() }
                TabDots(tabs: model.tabs, activeID: model.activeID, color: siteColor)
                    .onTapGesture { togglePanel(.spread) }
                    .accessibilityElement()
                    .accessibilityLabel("\(model.tabs.count) tabs")
                    .accessibilityHint("Shows all tabs")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { togglePanel(.spread) }
                DockIconButton(systemName: "square.grid.2x2", label: "Bookmarks and downloads",
                               tint: DockColors.ink, highlighted: panel == .library) { togglePanel(.library) }
            }
        }
        .padding(.horizontal, 6)
        .frame(width: width, height: center ? DockMetrics.centerHeight : DockMetrics.capsuleHeight)
        .background(DockColors.cap, in: Capsule())
        .overlay(Capsule().strokeBorder(DockColors.hairline, lineWidth: 0.5))
        .overlay(alignment: .bottom) {
            // While a page loads, a thin line in the site's color runs along the bottom.
            if tab.isLoading && !center {
                GeometryReader { g in
                    Capsule().fill(siteColor).frame(width: max(12, g.size.width * tab.progress), height: 2)
                }
                .frame(height: 2)
                .padding(.horizontal, 26)
                .padding(.bottom, 3)
                .animation(.easeOut(duration: 0.2), value: tab.progress)
            }
        }
        .shadow(color: .black.opacity(colorScheme == .dark ? 0.5 : 0.16), radius: 16, y: 6)
        .contextMenu { if !editing { capsuleMenu } }
        // Swipe sideways on the capsule to change tabs; swipe up to see them all.
        .simultaneousGesture(
            DragGesture(minimumDistance: 24).onEnded { v in
                guard !editing else { return }
                let dx = v.translation.width, dy = v.translation.height
                if abs(dx) > abs(dy), abs(dx) > 50 { model.cycleTab(dx < 0 ? 1 : -1) }
                else if dy < -40 { openPanel(.spread) }
            }
        )
    }

    /// The capsule standing on one edge: the same controls, top to bottom, with Back first.
    /// The address shows when you tap Search, in the capsule above the keyboard.
    private func sideCapsule(edge: HorizontalEdge) -> some View {
        VStack(spacing: 2) {
            DockIconButton(systemName: "chevron.backward", label: "Back") { tab.webView.goBack() }
                .disabled(!tab.canGoBack)
            DockIconButton(systemName: "magnifyingglass", label: "Search or type an address") {
                typingFromSide = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { focus = .address }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { if focus != .address { typingFromSide = false } }
            }
                .accessibilityValue(tab.url?.siteName ?? "")
            if let url = tab.url, ["http", "https"].contains(url.scheme ?? "") {
                let on = model.isBookmarked(url)
                DockIconButton(systemName: on ? "star.fill" : "star", label: on ? "Remove bookmark" : "Bookmark this page",
                               tint: on ? siteColor : DockColors.ink) { model.toggleBookmark(for: tab) }
            }
            if ringVisible {
                DownloadRing(downloads: downloads, color: siteColor) { openPanel(.library, tab: .downloads) }
            }
            if model.isPrivate { PrivateBadge() }
            TabDots(tabs: model.tabs, activeID: model.activeID, color: siteColor, vertical: true)
                .onTapGesture { togglePanel(.spread) }
                .accessibilityElement()
                .accessibilityLabel("\(model.tabs.count) tabs")
                .accessibilityHint("Shows all tabs")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { togglePanel(.spread) }
            DockIconButton(systemName: "square.grid.2x2", label: "Bookmarks and downloads",
                           tint: DockColors.ink, highlighted: panel == .library) { togglePanel(.library) }
        }
        .padding(.vertical, 6)
        .frame(width: DockMetrics.capsuleHeight)
        .background(DockColors.cap, in: Capsule())
        .overlay(Capsule().strokeBorder(DockColors.hairline, lineWidth: 0.5))
        .overlay(alignment: edge == .leading ? .trailing : .leading) {
            // While a page loads, a thin line in the site's color runs down the inner side.
            if tab.isLoading {
                GeometryReader { g in
                    Capsule().fill(siteColor).frame(width: 2, height: max(12, g.size.height * tab.progress))
                }
                .frame(width: 2)
                .padding(.vertical, 26)
                .padding(edge == .leading ? .trailing : .leading, 3)
                .animation(.easeOut(duration: 0.2), value: tab.progress)
            }
        }
        .shadow(color: .black.opacity(colorScheme == .dark ? 0.5 : 0.16), radius: 16, y: 6)
        .contextMenu { capsuleMenu }
        // Swipe along the capsule to change tabs; swipe across it to see them all.
        .simultaneousGesture(
            DragGesture(minimumDistance: 24).onEnded { v in
                let dx = v.translation.width, dy = v.translation.height
                if abs(dy) > abs(dx), abs(dy) > 50 { model.cycleTab(dy < 0 ? 1 : -1) }
                else if abs(dx) > 40 { openPanel(.spread) }
            }
        )
    }

    private var addressField: some View {
        // The placeholder only while typing: otherwise the centered label below says it.
        TextField("", text: $addressText, prompt: editing ? Text("Search or type an address") : nil)
            .accessibilityLabel("Search or type an address")
            .font(.system(size: 16))
            .foregroundStyle(editing ? DockColors.ink : .clear)
            .tint(siteColor)
            .focused($focus, equals: .address)
            .keyboardType(.webSearch)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.go)
            .onSubmit(submitAddress)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay {
                // While idle, show just the site, centered (the full address appears when you tap).
                if !editing {
                    HStack(spacing: 5) {
                        if tab.url?.scheme == "https" {
                            Image(systemName: "lock.fill").font(.system(size: 10)).foregroundStyle(DockColors.muted)
                        }
                        Text(tab.url?.siteName ?? "Search or type an address")
                            .font(.system(size: 15, weight: tab.url == nil ? .regular : .semibold))
                            .foregroundStyle(tab.url == nil ? DockColors.muted : DockColors.ink)
                            .lineLimit(1)
                    }
                    .allowsHitTesting(false)
                }
            }
    }

    @ViewBuilder private var capsuleMenu: some View {
        if let url = tab.url {
            Button("Find on Page", systemImage: "doc.text.magnifyingglass") { tab.showFind() }
            ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
            // Ad and tracker blocking for this site (when it's on at all).
            if ContentBlocker.shared.isOn, let host = url.host, ["http", "https"].contains(url.scheme ?? "") {
                if ContentBlocker.shared.isAllowed(host) {
                    Button("Turn On Blocking for This Site", systemImage: "shield") { tab.setBlocking(true) }
                } else {
                    Button("Turn Off Blocking for This Site", systemImage: "shield.slash") { tab.setBlocking(false) }
                }
            }
        }
        Button("Forward", systemImage: "chevron.forward") { tab.webView.goForward() }
            .disabled(!tab.canGoForward)
        if tab.url != nil {
            Button(tab.isLoading ? "Stop" : "Reload", systemImage: tab.isLoading ? "xmark" : "arrow.clockwise") {
                if tab.isLoading { tab.webView.stopLoading() } else { tab.reload() }
            }
        }
        Divider()
        Button("New Tab", systemImage: "plus.square.on.square") { model.newTab() }
        Button("Close Tab", systemImage: "xmark.square", role: .destructive) { model.close(tab) }
        if model.isPrivate {
            Button("Leave Private Browsing", systemImage: "hand.raised.slash") { model.leavePrivate() }
        } else {
            Button("Private Browsing", systemImage: "hand.raised") { model.enterPrivate() }
        }
        Divider()
        Button("History", systemImage: "clock") { openPanel(.library, tab: .history) }
        Button("Clear Browsing Data…", systemImage: "clock.arrow.circlepath") { settingsPage = SettingsSheet(startAt: .clearData) }
        Button("Settings", systemImage: "gearshape") { settingsPage = SettingsSheet(startAt: nil) }
    }

    private func submitAddress() {
        // If the best match starts with what you typed (e.g. "git" → github.com), open it.
        if let first = suggestions.first, first.completes {
            model.open(first.url)
        } else {
            model.navigate(addressText)
        }
        focus = nil
    }

    // MARK: Panels

    private func togglePanel(_ p: DockPanel) {
        if panel == p { panel = nil } else { openPanel(p) }
    }

    private func openPanel(_ p: DockPanel, tab libTab: LibraryTab? = nil) {
        focus = nil
        if let libTab { libraryTab = libTab }
        if p == .spread { tab.captureSnapshot() }
        panel = p
        model.wakeDock()
    }

    @ViewBuilder
    private func panelView(room: CGFloat, width: CGFloat, below: Bool, edge: HorizontalEdge? = nil) -> some View {
        let maxHeight = max(120, room)
        let shown: AnyView? = {
            if showSuggestions {
                return AnyView(SuggestionsPanel(query: addressText, suggestions: suggestions, maxHeight: maxHeight) { url in
                    model.open(url)
                    focus = nil
                } onSearch: {
                    model.navigate(addressText)
                    focus = nil
                })
            }
            switch panel {
            case .spread:
                return AnyView(TabSpread(model: model, maxHeight: maxHeight) { panel = nil })
            case .library:
                return AnyView(LibraryPanel(model: model, downloads: downloads, selection: $libraryTab,
                                            focus: $focus, previewURL: $previewURL, maxHeight: maxHeight,
                                            onSettings: { panel = nil; settingsPage = SettingsSheet(startAt: nil) },
                                            onClearData: { panel = nil; settingsPage = SettingsSheet(startAt: .clearData) }) { panel = nil })
            case nil:
                return nil
            }
        }()
        if let shown {
            shown
                .frame(width: min(width + 8, 600))
                .background(DockColors.cap, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(DockColors.hairline, lineWidth: 0.5))
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .shadow(color: .black.opacity(colorScheme == .dark ? 0.5 : 0.16), radius: 18, y: 6)
                .transition(.opacity.combined(with: edge == nil ? .offset(y: below ? -8 : 8)
                                                                : .offset(x: edge == .leading ? -8 : 8)))
        }
    }
}

// MARK: - Small dock parts

struct DockIconButton: View {
    let systemName: String
    let label: String
    var tint: Color = DockColors.ink
    var highlighted = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(tint)
                .opacity(isEnabled ? 1 : 0.3)
                .frame(width: 38, height: 38)
                .background(highlighted ? DockColors.hover : .clear, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// Tabs as dots; the current one is a longer pill in the site's color.
struct TabDots: View {
    let tabs: [BrowserTab]
    let activeID: UUID?
    let color: Color
    /// Upright, in the side dock (iPhone Duo).
    var vertical = false
    private var maxDots: Int { vertical ? 5 : 7 }

    var body: some View {
        let index = tabs.firstIndex { $0.id == activeID } ?? 0
        // With many tabs, show a window of dots around the current one.
        let start = max(0, min(index - maxDots / 2, tabs.count - maxDots))
        let shown = Array(tabs[start..<min(tabs.count, start + maxDots)])
        let stack = vertical ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 4))
        stack {
            ForEach(shown) { t in
                let long: CGFloat = t.id == activeID ? 16 : 6
                Capsule()
                    .fill(t.id == activeID ? color : DockColors.muted.opacity(0.45))
                    .frame(width: vertical ? 6 : long, height: vertical ? long : 6)
            }
            if tabs.count > maxDots {
                Text("\(tabs.count)").font(.system(size: 10, weight: .semibold)).foregroundStyle(DockColors.muted)
            }
        }
        .animation(.snappy, value: activeID)
        .frame(minWidth: vertical ? 44 : 30, minHeight: vertical ? 30 : 44)
        .padding(vertical ? .vertical : .horizontal, 6)
        .contentShape(Rectangle())
    }
}

/// A ring that fills as files download. Tap it to see your downloads.
struct DownloadRing: View {
    @ObservedObject var downloads: DownloadStore
    let color: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            TimelineView(.periodic(from: .now, by: 0.25)) { _ in
                let active = downloads.items.filter { $0.state == .downloading }
                let total = active.reduce(Int64(0)) { $0 + max(0, $1.total) }
                let got = active.reduce(Int64(0)) { $0 + $1.received }
                let fraction = active.isEmpty ? 1 : (total > 0 ? Double(got) / Double(total) : 0.25)
                ZStack {
                    Circle().stroke(DockColors.hover, lineWidth: 2)
                    Circle().trim(from: 0, to: fraction)
                        .stroke(active.isEmpty ? .clear : color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Image(systemName: "arrow.down").font(.system(size: 10, weight: .bold)).foregroundStyle(DockColors.ink)
                }
                .frame(width: 22, height: 22)
            }
            .frame(width: 38, height: 38)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Downloads")
    }
}

// MARK: - Colors (the same palette as the desktop dock)

enum DockColors {
    static let cap = dynamic(light: 0xFFFFFF, dark: 0x25272C)
    static let ink = dynamic(light: 0x16181D, dark: 0xECEDEF)
    static let muted = dynamic(light: 0x8A8F98, dark: 0x8E939C)
    static let hover = dynamic(light: 0xF0F1F3, dark: 0x2F3237)
    static let window = dynamic(light: 0xFFFFFF, dark: 0x16181D)
    static let hairline = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor.white.withAlphaComponent(0.1) : UIColor.black.withAlphaComponent(0.12) })
    static let rest = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(white: 0.93, alpha: 0.6) : UIColor(red: 22 / 255, green: 24 / 255, blue: 29 / 255, alpha: 0.55) })
    static let restRim = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
        ? UIColor.black.withAlphaComponent(0.45) : UIColor.white.withAlphaComponent(0.75) })

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }

    /// Whether a color is dark enough for light text on it (nil if it can't be read as RGB).
    static func isDark(_ color: UIColor) -> Bool? {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return nil }
        func lin(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        // Below this luminance, white text has more contrast than black.
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.179
    }

    /// Use the site's brand color only if it stands out against the capsule; otherwise ink.
    static func usable(_ color: UIColor?, dark: Bool) -> Color {
        guard let color else { return ink }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a), a > 0.5 else { return ink }
        func lin(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        let l = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
        let capsule: CGFloat = dark ? 0.02 : 1
        let contrast = (max(l, capsule) + 0.05) / (min(l, capsule) + 0.05)
        return contrast >= 2.2 ? Color(uiColor: color) : ink
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                  blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

/// Shown in the dock while browsing privately.
struct PrivateBadge: View {
    var body: some View {
        Image(systemName: "hand.raised.fill")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(DockColors.cap)
            .frame(width: 24, height: 24)
            .background(DockColors.ink, in: Circle())
            .padding(.horizontal, 2)
            .accessibilityLabel("Private browsing")
    }
}
