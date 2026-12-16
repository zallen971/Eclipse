# Eclipse

A simple tabbed web browser for **Windows, macOS, Linux** (`desktop/`) and **iPhone/iPad** (`ios/`).

| | Desktop (`desktop/`) | iOS (`ios/`) |
|---|---|---|
| Engine | Chromium, via Electron | WebKit (Apple requires it for iOS browsers) |
| Language | JavaScript / HTML / CSS | Swift / SwiftUI |
| Build on | Any OS (installers: see below) | A Mac with Xcode |

## Features

**The toolbar (desktop).** A bar across the top of the window, with the page below it. Each part has an area
of its own: back and forward; the address field (the site and its path, with the bookmark star and reload at
its end); the tabs; the tools (downloads, profile, the library, and the ⋯ menu); and, on Windows and Linux, the
window buttons (on a Mac, the window's own buttons sit at the left). Suggestions, the tab spread, the library,
the menu and find drop down below the bar, under what opened them. Drag an empty part of the bar to move the
window. **It hides while you read** (Settings › General › Toolbar › Hide it while you read, on by default): the
bar slides up out of sight and the page fills the window. It comes back over the page when you move the pointer
to the top edge, press **Ctrl/Cmd+L**, open a new tab, use find or one of its menus, and for a moment after you
go to a page, so you see where you are. Turn the setting off to keep the bar showing, with the page below it. Prefer the page to fill the window? Settings › General › Toolbar › **Floating dock at the bottom**
gives you the dock described next.

**The floating dock (desktop, Settings › Toolbar).** No toolbar: every page fills the whole window.
- At rest, the browser is a short line at the bottom center. Move the pointer toward it, or press
  **Ctrl/Cmd+L**, and it grows into a capsule with the address, back/forward, tabs and window controls.
  Move away and it shrinks back. While a page loads, the resting line shimmers.
- On a new tab, the capsule rises to the middle of the window as the search field, with your favorites
  beneath it, and the cursor is already in it: open a tab and start typing. When you go somewhere, it
  glides back down.
- Tabs are dots. The current tab is a longer pill in the site's own color (when the site declares one).
  Hover a dot to preview its name, click to switch, middle-click to close, right-click for more.
- **Tab spread:** rest the pointer on the dots and every tab fans out above the capsule as a picture of
  its page. Click one to switch, middle-click to close. Ctrl+Tab shows the spread briefly as you cycle.
- **Moving tabs (desktop):** drag a dot along the dock, or a picture in the tab spread, to put that tab
  somewhere else; the others make room as you go. Or use Navigate › Move Tab Left / Move Tab Right
  (Ctrl+Shift+PageUp / PageDown, on a Mac too), or right-click a dot.
- **Suggestions as you type:** pages you have visited and your favorites appear under the address as you
  type, best match first. Arrow keys pick one, Enter opens it. History stays on your computer (unless you
  turn on sync); clear it from **History → Clear Browsing Data…** (Ctrl/Cmd+Shift+Delete).
- **Find in page:** Ctrl/Cmd+F turns the capsule into a search field with a match count. Enter / Shift+Enter
  (or Ctrl/Cmd+G / Shift+G) move between matches; Esc closes it.
- **Library menu:** the four-square button in the capsule opens one panel with three tabs:
  - **Bookmarks:** folders first, then the bookmarks in the folder you're in; click a folder to open it
    and the arrow at the top to go back. Search looks through every folder. Click a bookmark to open it
    (Ctrl/Cmd-click or middle-click for a new tab). Its ⋯ button (or a right-click) moves it to another
    folder or a new one, or removes it; a folder's ⋯ opens all of it in tabs, renames it or deletes it.
    A folder exists while something is in it. Shortcut: Ctrl/Cmd+Shift+O.
  - **Downloads:** files go straight to your Downloads folder (a number is added if the name is taken).
    While something downloads, a progress ring appears in the capsule; click it to jump here. Open a
    file, show it in its folder, or cancel. Shortcut: Ctrl+J (Mac: Cmd+Shift+J).
  - **Extensions:** click an extension to open its popup, use the switch to turn it off or on, and the
    ⋯ button for its options or to remove it. **Get extensions** opens the Chrome Web Store, where
    **Add to Chrome** installs into this browser after showing what the extension will be able to do.
    **Load from folder…** adds an unpacked extension (for developers). Extensions can also add items
    to the right-click menu.
  - **Extension side panels:** extensions that have a side panel (such as Claude) open it at the right of
    the window, beside the page, with the extension's name and a close button above it. A panel opened
    for one tab shows only on that tab. While an extension controls a tab (Claude acting in the page, for
    example), the panel's header says so, with a **Stop** button, and the tab's dot has an amber ring.
    Tabs an extension groups show the group's color under their dot.
  - **Extension shortcuts:** extensions' keyboard shortcuts work as in Chrome. Each gets the key the extension
    suggests unless the browser or another extension already uses it. Change or remove them in
    Settings › Extension shortcuts: click a shortcut and press the keys you want.
  Click back into the page or press Esc to close the menu.
- The three small dots at the left of the capsule close, minimize and maximize the window. Drag the
  capsule to move the window.
- **Moving the window:** move the pointer to the top edge of the window and a slim bar slides in with the
  page's title and the window buttons (on a Mac, its own red, yellow and green buttons). Drag it to move
  the window; double-click it to maximize (or whatever your system does on a double-click). It slides
  away when the pointer leaves, and doesn't appear while a video or page is full screen.
- The address shows just the site (e.g. `github.com`) until you click it.

**The floating dock (iPhone and iPad).** The same idea, made for touch:
- The page fills the screen. The dock is a capsule near the bottom: back, the site, a star to bookmark,
  the tab dots, and the library button.
- Scroll down to read and the dock rests as a short line; scroll up, tap the line, or open a page and it
  comes back.
- On a new tab, the capsule sits in the middle as the search field, with your favorites beneath it.
- **iPhone Duo:** like the system bars, the dock stands on the side of the outer display, and of the inner
  display in landscape (back, search, star, tab dots, library, top to bottom). It sits in the system's side
  column, below the status bar, and stays out there since it covers nothing; the column takes the page's
  color. Tap the magnifying glass to type an address in the usual capsule above the keyboard. While the
  phone is partly folded, the dock and its panels stay on one side of the fold. On other iPhones and iPads
  nothing changes.
- The status bar's area takes the page's color, with status text that shows up on it.
- Tap the address to type. Suggestions from your history and bookmarks appear as you type.
- **Tabs:** tap the dots to see every tab as a picture of its page (with a + for a new tab), or swipe
  sideways on the capsule to switch tabs.
- **Library:** Bookmarks, in folders (tap a folder to open it; search looks through all of them; touch
  and hold a bookmark to move it to another folder or a new one, or a folder to rename or delete it) and Downloads. Downloads are saved in
  the Files app under On My iPhone › Eclipse › Downloads; tap one to preview it.
- **Touch and hold the capsule** for Find on Page, Share, Copy Link, Forward, Reload, New Tab, Close Tab
  Clear Browsing Data and Settings.
- Extensions are desktop-only: Apple doesn't allow browser extensions in iOS apps other than Safari.

**Settings & Privacy.** Desktop: Settings in the ⋯ menu, File › Settings (Ctrl+,) or
the app menu on Mac (Cmd+,), or type `browser://settings`. iOS: Settings in the dock's menu or the library.
- Search engine (Google, Bing, DuckDuckGo, Brave Search, Ecosia) and home page (start page or a web address)
- What the start page shows under the search field: your top-level bookmarks (the default), one bookmark
  folder, your most visited sites (one per site), or nothing
- Clear browsing data from the last hour, day, week, 4 weeks or all time: history, cookies and site data,
  cached files, the downloads list, and (desktop) site permission answers. Desktop shortcut: Ctrl/Cmd+Shift+Delete.
  On desktop the time range applies to history and the downloads list; Electron can only clear cookies, site data
  and the cache completely. On iOS the time range applies to everything. Extensions' own data is never cleared.

**Importing bookmarks.** Desktop: Settings › Bookmarks, Bookmarks › Import Bookmarks…, or *Import bookmarks…* at
the bottom of the library's Bookmarks tab. Pick another browser on this computer (Chrome, Edge, Brave, Vivaldi,
Opera, Chromium or Firefox, each profile listed separately) or a bookmarks file. iOS: Settings › Import
Bookmarks…, with a bookmarks file. A bookmarks file is the `.html` file any browser exports; for Safari, use
File › Export › Bookmarks… on a Mac. Folders come along; what was on the other browser's bookmarks bar goes to
the top level. Bookmarks you already have are skipped, except that one sitting at the top level here is put in
the folder it's in there. The start page shows the first 24 top-level bookmarks (unless you chose something else for
it in Settings); folders and the rest are in the library. With sync on, imported bookmarks and folders reach your other devices too.

**Profiles (desktop).** Keep, for example, Work and Personal apart: each profile has its own bookmarks, history,
sign-ins (cookies), extensions, settings and sync, and opens in its own window, so both can be open side by side.
Add, rename, recolor or remove profiles in Settings › Profiles; with more than one, the dock shows the profile's
initial in its color (click it to open another profile) and the window title names it. The Profiles menu does the
same. Your existing data is the first profile, "Personal" (rename it if you like); it can't be removed. Removing
another profile deletes its data on that computer, after asking, and only while its window is closed. Under the
hood each profile runs as its own instance of the app with its own data folder (`Profiles/<id>` inside the app's
data folder), so nothing leaks between them; on a Mac each open profile shows its own icon in the Dock. **Each profile is an app of its own:** profiles other
than the first get the Eclipse icon with a badge in the profile's color and initial, and a launcher named, for
example, "Eclipse (Work)" that opens that profile. On Windows it's in the Start menu, and the profile's windows
get their own taskbar button: pin it to keep the profile on the taskbar. On a Mac each profile has a small app
of its own in `~/Applications` ("Eclipse (Work)") that runs Eclipse as that profile, so the open profile shows in
the Dock as that app, with its badge: choose Options › Keep in Dock on it, and clicking it later opens that
profile (keeping the plain Eclipse icon opens the first profile). Opening a profile from the Profiles menu or
Settings goes through its app too. The app is updated in place, so a kept Dock icon survives renames, new colors
and updates. On Linux (the AppImage) it's in your app list; most docks still group the windows of every profile under
one Eclipse icon, because the window class comes from the app and can't differ per profile. Launchers follow
renames and color changes and go away with their profile; they're made by installed copies only. Each
profile has its own sync (its own folder, passphrase and devices), set up in that profile's window; Settings ›
Sync says which profile it's for, and Settings › Profiles shows where each one syncs. By default the first profile
syncs in `Eclipse Sync` and others in `Eclipse Sync (<name>)`, so two profiles can share a cloud folder without
mixing. When a folder already has syncs in it, setup offers **Sync with**: join one of them (say, this computer's
"Work" profile with the other computer's first profile, whatever their names) or start a new one. The iOS app has
no profiles; it syncs with whichever profile uses `Eclipse Sync` (the first one). Code: `desktop/profiles.js`.

**Passwords.** When you sign in to a site, Eclipse offers to save the password (or update it, if it changed),
and fills it in the next time you click into that site's sign-in form; with several saved for one site, a menu asks
which. A password is only filled on the exact site (scheme, host and port) it was saved on, and only on secure
pages. Saved passwords are encrypted by the operating system (Keychain, Windows DPAPI, or the Linux keyring) in the
profile's `passwords.json`; see, copy or delete them in Settings › Passwords. Desktop only for now.
Code: `desktop/passwords.js` and `desktop/passwords-preload.js`.

**Sync.** Bookmarks, history (the latest 2,000 pages), settings, extensions and passwords, between your computers
(bookmarks, history and settings also with iPhones and iPads), through a folder that iCloud Drive, OneDrive, Dropbox or Google Drive already keeps the same on your
devices. There is no server: each device writes its own file into `Eclipse Sync` in that folder and reads the
others'. The files are encrypted (AES-256-GCM) with a key made from a passphrase you choose (PBKDF2-SHA256, 600,000
rounds); the cloud service can't read them, and a forgotten passphrase can't be recovered. Removing a bookmark or
clearing history, an extension or a password is passed on to your other devices too. Extensions sync as Chrome
Web Store IDs with whether each is on; other computers add them from the store (ones loaded from a folder don't
sync). Settings › Sync lists each device with when it last saved and how many bookmarks, extensions and passwords
it has, so you can see data arriving. Device files are written in place rather than replaced, which cloud drives
(Google Drive especially) pick up more reliably, and a device rewrites its file if the copy in the folder is
missing, damaged or out of date. Set it up in Settings › Sync with the same folder and
passphrase on each device. On a computer, Settings › Sync finds the folders of Google Drive (the Google Drive for
desktop app), iCloud Drive, OneDrive and Dropbox and offers each as a one-click **Use Google Drive** button (or
**Choose a folder…** for any other, which on a Mac opens where those services keep their folders). On a Mac,
Google Drive, OneDrive and Dropbox live in `~/Library/CloudStorage`; they're offered without looking inside first,
because that can wait on a macOS permission prompt. If macOS asks whether Eclipse may access them, choose Allow. iPhone and Windows can only share iCloud Drive if iCloud for Windows is installed;
OneDrive and Dropbox work on iPhone through their apps. Open tabs aren't synced.
Code: `desktop/sync.js` and `ios/Eclipse/Sync.swift` share one file format and must be kept in step.

**Default browser (desktop).** Eclipse is listed as a web browser on Windows, macOS and Linux, so links you click
in other apps can open in it. Settings › General › Default browser shows whether it is, and **Make default**:
- **macOS** asks you to confirm.
- **Windows** opens Settings › Default apps at Eclipse: choose it there (Windows doesn't let apps make themselves
  the default). This needs the installer (`Eclipse-Setup-….exe`), which lists Eclipse as a browser
  (`build/installer.nsh`); uninstalling removes that.
- **Linux** sets it with `xdg-settings` (for the `.deb`, or an AppImage added to your apps menu).
Links open in the first profile's window. A copy started with `npm start` can't be the default.

**Ad and tracker blocking (desktop).** On by default. Eclipse blocks ads and trackers with the filter lists
most blockers use (EasyList, EasyPrivacy and uBlock Origin's), and hides the empty spaces ads leave behind. It
uses Ghostery's open-source blocking engine (`@ghostery/adblocker`, MPL-2.0). The lists are downloaded when
Eclipse first starts and refreshed every few days; they're kept, compiled, in `adblock-engine.bin` in the app's
data folder and shared by all profiles. The ⋯ menu shows how many requests were blocked on the
current page and has a switch to turn blocking off for that site (it reloads the page). Settings › Privacy
turns it off everywhere and lists the sites where it's off. Some trackers are replaced with a harmless stand-in
rather than blocked, so pages that expect them keep working. Pages you open yourself are never blocked, and
neither are extensions. Code: `desktop/blocker.js`.

**Private window (desktop).** File › New Private Window (Ctrl/Cmd+Shift+N), or in the ⋯ menu. It opens as
its own instance of the app with a temporary data folder, so cookies, sign-ins, history, cache and downloads list
are forgotten when it closes; the folder is deleted then (or, if that can't be done, the next time Eclipse
starts). It starts with a copy of the profile's bookmarks (which can't be changed in it) and settings (changes
last until it closes). Sync, saved passwords
and extensions aren't used in it, and it doesn't offer to save passwords. The dock turns dark violet with a
mask in place of the profile badge, and the window title says "(Private)". Files you download stay where you
saved them. Private isn't invisible: sites, your network and your internet provider can still see what you visit.

**Print and Save as PDF (desktop).** File › Print… (Ctrl/Cmd+P) opens the system print dialog. File › Save as
PDF… (Ctrl/Cmd+Shift+P) saves the page as a PDF, on Letter paper in the US and Canada (and a few other
countries) and A4 elsewhere, and lists it in Downloads. Both are also in the ⋯ menu and the page's
right-click menu.

**Updates (desktop).** Eclipse checks for a new version shortly after it starts and every 6 hours and downloads
it in the background. When it's ready, a small blue dot appears on the ⋯ menu button and the menu offers
**Restart**; otherwise it updates the next time you quit. No dialog box interrupts you. To check right away,
choose **Check for Updates…** (the Eclipse menu on a Mac, the Help menu on Windows and Linux): it opens the ⋯ menu,
which shows the check as it happens, whether you're up to date, a **Download** button for a newer version (when
automatic downloading is off), download progress, or what went wrong, with **Try again**. Settings › About shows the same, with a switch to turn
automatic downloading off. On a Mac, because the app isn't signed with an Apple Developer ID (macOS's own
updater only installs signed apps), Eclipse downloads the new `.dmg` itself, checks it against the SHA-256
checksum GitHub lists for it, and on restart (or when you quit) replaces the app with the new one; if it can't
replace the app (for example, it's somewhere Eclipse can't write), it opens the `.dmg` for you to drag Eclipse
into Applications. The `.deb` isn't updated by Eclipse (reinstall it, or use the AppImage), and neither is a
copy started with `npm start`. Updates come from this repository's
[Releases](https://github.com/zallen971/Eclipse/releases) page (see *Releases and updates* below).
`ECLIPSE_NO_UPDATES=1` turns updates off. Code: `desktop/updates.js`.

**Everything else**
- Address bar that takes a web address or a search
- Bookmarks (the star in the dock, or Ctrl/Cmd+D), shown as favorites on the new-tab page
- A friendly error page with retry
- **Desktop:** keyboard shortcuts (below), zoom, right-click menu (open link in new tab, copy link, search for selection, Inspect), developer tools, full-screen video, and PDFs (below)
- **iOS:** pull to refresh, swipe from the edge to go back/forward, light/dark mode, private browsing, History, tabs kept between launches, ad and tracker blocking

**Keyboard shortcuts (desktop).** Help › Keyboard Shortcuts (Ctrl/Cmd+/) lists them all, in Settings; the list
is made from the menus, so it always matches. The main ones (Cmd on Mac, Ctrl elsewhere): **T** new tab ·
**W** close tab · **Shift+T** reopen a closed tab (with its back/forward history, where it was) · **1–8** go to
that tab, **9** the last one · **L** address (also F6, and Alt+D, Ctrl+E, Ctrl+K on Windows/Linux) ·
**R** reload · **D** bookmark · **F** find · **+ / − / 0** zoom · **P** print · **Shift+P** save as PDF ·
**Shift+N** private window · **,** settings. Next/previous tab: **Ctrl+Tab / Ctrl+Shift+Tab**, **Ctrl+PageDown /
PageUp**, and on a Mac **Cmd+Option+→ / ←** and **Cmd+Shift+] / [**. In the address field, **Alt+Enter** (Mac:
**Cmd+Return**) opens what you typed in a new tab. **Esc** stops a page that's loading. Cmd/Ctrl-click (or
middle-click) opens a link in a tab behind the one you're on. Mac: **Cmd+Shift+W** closes the window.

**PDFs (desktop).** PDFs open in the tab, in Chromium's own PDF viewer (zoom, page thumbnails, search, print,
download). A PDF a site sends as a download still downloads. Save as PDF on a PDF tab saves the file itself.
Eclipse can also be chosen to open PDF files from Finder, File Explorer or a Linux file manager (Open With).

**Site permissions (desktop).** When a site wants your location, camera, microphone or notifications, Eclipse
asks once, under the address field (not in a separate window): **Allow** or **Block**. The answer is remembered
for that site, so it doesn't ask again (in a private window, only until the window closes). Press Esc to close
the question without answering; the site gets a no for now and can ask again next time. Settings › Privacy ›
Site permissions lists your answers, where you can switch one between Allowed and Blocked or Forget it.
They're stored on this computer, per profile, in `site-permissions.json` (not synced).

**Site permissions (iOS).** Location, camera and microphone work the same way: the first time a site asks, an
alert offers **Allow** or **Block**, and the answer is remembered for that site. (The first time any site uses
one, iOS also asks once whether Eclipse may use it.) Settings › Privacy › Site Permissions lists the answers,
to change or forget; Clear Browsing Data has a *Site permissions* option. Location goes through a small bridge
to Core Location, since WebKit has no public way to answer a site's location request; a site sees an ordinary
`navigator.geolocation`. Code: `ios/Eclipse/SitePermissions.swift`.

**History.** Desktop: History › Show History (Cmd+Y on a Mac, Ctrl+H elsewhere) or the History tab in the
library. iOS: the History tab in the library, or History in the dock's menu. Pages are listed newest first,
grouped by day, with a search field; open one, open it in a new tab, or remove it (right-click on desktop,
touch and hold on iOS). Removing a page also removes it on your other synced devices. *Clear browsing data*
is at the bottom of the list. Private browsing doesn't add to History.

**Tabs (iOS).** Your tabs are kept when the app is closed and come back the next time you open it, each with
its back/forward history. Only the tab you were on loads straight away; the others load when you go to them.
Private tabs aren't kept.

**Ad and tracker blocking (iOS).** On by default, with the same lists as desktop (EasyList and EasyPrivacy).
WebKit can't use the lists as they are, so Eclipse converts them to its content-blocking rules (about 225,000;
`ios/Eclipse/FilterLists.swift`), downloads them the first time the app starts and refreshes them every few
days. Rules with no WebKit equivalent are left out (for example, hiding rules that apply to every site, and
rules that rewrite requests), so it blocks a little less than desktop. Settings › Privacy › Ad and Tracker
Blocking turns it off and lists the sites where it's off; to turn it off for one site, touch and hold the dock
while you're on it. These are the same settings as desktop's, so with Sync on they follow you. A test on
GitHub's Mac runner converts the real lists, compiles them with WebKit, and checks blocking in a web view
(`ios/Tests/FilterLists`).

**Private browsing (iOS).** Open your tabs and tap **Private browsing** (after **New tab**), or long-press the
address bar and choose **Private Browsing**. Your tabs are set aside and private ones open, with their own
temporary cookies and site data; pages aren't added to History, and answers to permission questions last only
until you leave. A hand badge shows in the dock. **Leave private browsing** (in the same places) closes the
private tabs, forgets what they stored, and brings your tabs back.

**Dark mode and websites (desktop).** In dark mode, a site that doesn't support dark mode shows on white, as
in other browsers. Eclipse's own pages follow the system.

**About extensions.** Support comes from the open-source (MIT) libraries
[electron-chrome-extensions](https://github.com/samuelmaddock/electron-browser-shell) and electron-chrome-web-store.
Eclipse adds what those libraries lack, the way Chrome does it (`desktop/extension-apis.js` and
`extension-apis.preload.js`): side panels (`chrome.sidePanel`), tab groups (`chrome.tabGroups`, `tabs.group`),
keyboard shortcuts (`chrome.commands`), web sign-in windows (`chrome.identity.launchWebAuthFlow`), messages from
the extension's own websites (`externally_connectable`, used by Claude's sign-in), `chrome.debugger` for the tabs it
may access, `tabs.captureVisibleTab`, and side panels in `runtime.getContexts`. Most popular extensions work, but
this is not Chrome: some features are still missing (for example Chrome sync, signing in with a Google account
through `chrome.identity.getAuthToken`, and anything an extension sets up only in `chrome.runtime.onInstalled`).
Web Store extensions are kept up to date automatically. They are stored in the app's data folder under
`Extensions`; which ones are turned off, and the shortcuts you chose, are kept in `extensions.json`.

**About Google sign-in.** Google refuses to sign in browsers built on Electron ("This browser or app may
not be secure"). Eclipse has two ways past that (`setupSignIn` in `main.js` and `signin-preload.js`):

- **Chrome (tried first):** on Google's sites Eclipse presents itself as Google Chrome everywhere Google
  looks: the user agent, the brand headers (which Electron leaves off page loads), `navigator.userAgentData`,
  and, on `accounts.google.com`, `window.chrome`.
- **Firefox (fallback):** on `accounts.google.com` only, Eclipse presents itself as the current Firefox
  (version looked up from Mozilla once a day).

If Google still shows "Couldn't sign you in", Eclipse switches to the other way, restarts that sign-in once,
and remembers what it used in `sign-in.json` in the profile's data folder. Other sites see the browser
unchanged. Google can change its checks at any time, so this may stop working.

## Desktop

Requires [Node.js](https://nodejs.org) 20 or newer.

```bash
cd desktop
npm install
npm start          # run the browser
```

### Making installers

electron-builder can only make each OS's installer on that OS (a Mac app must be built on a Mac).

```bash
npm run dist:win     # on Windows → dist/Eclipse-Setup-0.3.10.exe
npm run dist:mac     # on a Mac   → dist/Eclipse-0.3.10.dmg
npm run dist:linux   # on Linux   → dist/Eclipse-0.3.10.AppImage and .deb
```

**Without owning all three computers:** the included workflow `.github/workflows/build-desktop.yml` builds all
three on GitHub's machines (the Mac app for both Apple silicon and Intel). Run it from the repository's
**Actions** tab and download the installers from the run's page, or make a release: set `version` in
`desktop/package.json`, then run the workflow with **Make a release** ticked (or push a matching tag, e.g. `v0.1.0`), and the
installers are attached to a new release on the repository's **Releases** page.

### Releases and updates

Installed copies update themselves from this repository's releases. That works because the repository is
public: an app can't download from a private repository without a GitHub token built into it, which anyone
could pull out of the app. (If it's ever made private again, updates stop; publish the installers to a
separate public repository instead, and point `UPDATE_REPO` in `desktop/main.js` and `build.publish` in
`desktop/package.json` at it.)

Every release made with the workflow (*Make a release* ticked) carries, next to the installers, the update
files installed copies read (`latest.yml`, `latest-linux.yml`, `.blockmap`s). The release is published only
once every installer is in it, so installed copies never see a half-finished one. If a release run is
cancelled or fails, run it again: it reuses the unfinished draft. A version installed before 0.3.0 has no
updater, so install 0.3.0 by hand once.

To try an update without publishing, run an installed (older) AppImage or Windows build with
`ECLIPSE_UPDATE_TEST_URL=http://127.0.0.1:8080/` pointing at a local web server that serves a newer build's
installer and `latest*.yml` (only `localhost` addresses are accepted).

**Code signing:** the installers are unsigned. Windows will show a SmartScreen warning ("More info → Run anyway")
and macOS will block the app until you right-click it and choose Open. For wider distribution you need a
Windows code-signing certificate and an Apple Developer ID; see https://www.electron.build/code-signing.

## iOS

Requires a Mac with Xcode 27.1 or newer (the iOS 27.1 SDK, for iPhone Duo's fold and camera regions).
The app still runs on iOS 17 and later.

```bash
brew install xcodegen
cd ios
xcodegen            # creates Eclipse.xcodeproj
open Eclipse.xcodeproj
```

In Xcode, select the **Eclipse** target → **Signing & Capabilities** → choose your Team. Then pick a simulator
or a connected iPhone and press **Run** (⌘R).

- A free Apple ID can install the app on your own iPhone, but the install expires after 7 days.
- Sharing it through TestFlight or the App Store needs a paid Apple Developer account.

**After pulling updates, run `xcodegen` again** (in `ios`) before building. The Xcode project lists the app's
Swift files when it is generated, so an old one misses files added since. Xcode then reports errors such as
"Cannot find 'SitePermissionStore' in scope". Regenerating also resets the Team, so choose it again.

> Every push that changes `ios/` is compiled on GitHub's Mac runner (the **Build iOS** check). If Xcode reports
> errors after you regenerate, paste them back to Claude to fix.

## Customizing

| What | Desktop | iOS |
|---|---|---|
| App name | `APP_NAME` in `main.js`, `productName` in `package.json` | `appName` in `BrowserModel.swift`, `CFBundleDisplayName` in `project.yml` |
| Search engine (default; also in Settings) | `SEARCH_ENGINE` and `SEARCH_ENGINES` in `main.js` | `defaultSearchEngine` in `BrowserModel.swift`, `SearchEngine` in `Settings.swift` |
| Home page (default; also in Settings) | `HOME_PAGE` in `main.js` | `defaultHomePage` in `BrowserModel.swift` |
| App ID | `build.appId` in `package.json` | `PRODUCT_BUNDLE_IDENTIFIER` in `project.yml` |
| Icon | `desktop/build/icon.png` (1024×1024, Windows/Linux); `desktop/build/icon.icns` (Mac) | `ios/Eclipse/Assets.xcassets/AppIcon.appiconset/icon.png` (1024×1024, no transparency) |
| Look | `desktop/ui/style.css` (colors at the top); dock size, wake distance and timing in `DOCK` in `main.js` | `DockColors` and `DockMetrics` in `ios/Eclipse/ContentView.swift` |

## Keep it updated

A browser is only as secure as its engine. On desktop, update Electron regularly to get Chromium security fixes:
`npm install --save-dev electron@latest`, test the browser, then rebuild the installers. On iOS, WebKit updates
arrive with iOS updates, so no action is needed.

## Project layout

```
desktop/
  main.js          window, tabs, bookmarks, menus/shortcuts, permission prompts
  preload.js       the small, safe bridge between the UI and main.js
  sync.js          sync through a cloud folder: encryption, file format, merging
  import.js        importing bookmarks from other browsers and bookmarks files
  profiles.js      profiles: the list, their data folders, opening one in its own window
  profileicons.js  each profile's badged icon and launcher (Start menu, ~/Applications, app list)
  cloudfolders.js  finds Google Drive, iCloud Drive, OneDrive and Dropbox folders for sync
  passwords.js     saved passwords: storage (encrypted by the OS), what to offer to save
  blocker.js       ad and tracker blocking (filter lists, per-site switch, blocked counts)
  updates.js       automatic updates (electron-updater; the Mac's own .dmg-based updater)
  settings-preload.js / signin-preload.js / passwords-preload.js
                   page scripts for the Settings page, Google sign-in, and saving/filling passwords
  ui/index.html    the toolbar: a bar at the top, or the floating dock (address, tabs, buttons, menu)
  ui/ui.js         renders the browser state, sends clicks to main.js
  ui/style.css     browser look (follows the system's light/dark mode)
  ui/newtab.html   start page with favorites (ui/newtab.js renders them)
  ui/settings.html the Settings page (ui/settings.js)
  ui/topbar.html   the bar at the top for moving the window (ui/topbar.js)
  build/installer.nsh  Windows installer: lists Eclipse as a web browser
  build/icon.png   app icon (Windows/Linux)
  build/icon.icns  app icon (Mac)
ios/
  project.yml                 XcodeGen project definition
  Eclipse/EclipseApp.swift
  Eclipse/BrowserModel.swift  tabs, navigation, bookmarks
  Eclipse/ContentView.swift   the browser screen and the dock
  Eclipse/Fold.swift          where the dock goes on iPhone Duo (side column, fold, cameras)
  Eclipse/StatusBar.swift     status bar text color, to match the page's color behind it
  Eclipse/Panels.swift        suggestions, tab spread, library
  Eclipse/Pages.swift         start page and error page
  Eclipse/Downloads.swift     downloads
  Eclipse/Settings.swift      Settings, Clear Browsing Data
  Eclipse/BookmarkImport.swift  reading a bookmarks file
  Eclipse/Sync.swift          sync through a cloud folder (same format as desktop/sync.js)
  Eclipse/Assets.xcassets     app icon, accent color
.github/workflows/build-desktop.yml   builds desktop installers on Windows, Mac and Linux
```
