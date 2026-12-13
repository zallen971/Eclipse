# My Browser

A simple tabbed web browser for **Windows, macOS, Linux** (`desktop/`) and **iPhone/iPad** (`ios/`).

| | Desktop (`desktop/`) | iOS (`ios/`) |
|---|---|---|
| Engine | Chromium, via Electron | WebKit (Apple requires it for iOS browsers) |
| Language | JavaScript / HTML / CSS | Swift / SwiftUI |
| Build on | Any OS (installers: see below) | A Mac with Xcode |

## Features

**The floating dock (desktop).** There are no toolbars: every page fills the whole window.
- At rest, the browser is a short line at the bottom center. Move the pointer toward it, or press
  **Ctrl/Cmd+L**, and it grows into a capsule with the address, back/forward, tabs and window controls.
  Move away and it shrinks back. While a page loads, the resting line shimmers.
- On a new tab, the capsule rises to the middle of the window as the search field, with your favorites
  beneath it. When you go somewhere, it glides back down.
- Tabs are dots. The current tab is a longer pill in the site's own color (when the site declares one).
  Hover a dot to preview its name, click to switch, middle-click to close, right-click for more.
- **Tab spread:** rest the pointer on the dots and every tab fans out above the capsule as a picture of
  its page. Click one to switch, middle-click to close. Ctrl+Tab shows the spread briefly as you cycle.
- **Suggestions as you type:** pages you have visited and your favorites appear under the address as you
  type, best match first. Arrow keys pick one, Enter opens it. History stays on your computer; clear it
  from **History → Clear History…** (Ctrl/Cmd+Shift+Delete).
- **Find in page:** Ctrl/Cmd+F turns the capsule into a search field with a match count. Enter / Shift+Enter
  (or Ctrl/Cmd+G / Shift+G) move between matches; Esc closes it.
- **Library menu:** the four-square button in the capsule opens one panel with three tabs:
  - **Bookmarks:** search your bookmarks, click to open (Ctrl/Cmd-click or middle-click for a new tab),
    or remove one with its ×. Shortcut: Ctrl/Cmd+Shift+O.
  - **Downloads:** files go straight to your Downloads folder (a number is added if the name is taken).
    While something downloads, a progress ring appears in the capsule; click it to jump here. Open a
    file, show it in its folder, or cancel. Shortcut: Ctrl+J (Mac: Cmd+Shift+J).
  - **Extensions:** click an extension to open its popup, use the switch to turn it off or on, and the
    ⋯ button for its options or to remove it. **Get extensions** opens the Chrome Web Store, where
    **Add to Chrome** installs into this browser after showing what the extension will be able to do.
    **Load from folder…** adds an unpacked extension (for developers). Extensions can also add items
    to the right-click menu.
  Click back into the page or press Esc to close the menu.
- The three small dots at the left of the capsule close, minimize and maximize the window. Drag the
  capsule to move the window.
- The address shows just the site (e.g. `github.com`) until you click it.

**The floating dock (iPhone and iPad).** The same idea, made for touch:
- The page fills the screen. The dock is a capsule near the bottom: back, the site, a star to bookmark,
  the tab dots, and the library button.
- Scroll down to read and the dock rests as a short line; scroll up, tap the line, or open a page and it
  comes back.
- On a new tab, the capsule sits in the middle as the search field, with your favorites beneath it.
- Tap the address to type. Suggestions from your history and bookmarks appear as you type.
- **Tabs:** tap the dots to see every tab as a picture of its page (with a + for a new tab), or swipe
  sideways on the capsule to switch tabs.
- **Library:** Bookmarks (searchable; touch and hold one for more) and Downloads. Downloads are saved in
  the Files app under On My iPhone › My Browser › Downloads; tap one to preview it.
- **Touch and hold the capsule** for Find on Page, Share, Copy Link, Forward, Reload, New Tab, Close Tab
  and Clear History.
- Extensions are desktop-only: Apple doesn't allow browser extensions in iOS apps other than Safari.

**Everything else**
- Address bar that takes a web address or a search
- Bookmarks (the star in the dock, or Ctrl/Cmd+D), shown as favorites on the new-tab page
- A friendly error page with retry
- **Desktop:** keyboard shortcuts (below), zoom, right-click menu (open link in new tab, copy link, search for selection, Inspect), developer tools, full-screen video, and an Allow/Block prompt before a site can use the camera, microphone, location or notifications
- **iOS:** pull to refresh, swipe from the edge to go back/forward, light/dark mode

Desktop shortcuts (Cmd on Mac, Ctrl elsewhere): **T** new tab · **W** close tab · **L** address ·
**R** reload · **D** bookmark · **F** find · **G / Shift+G** next/previous match · **+ / − / 0** zoom ·
**Ctrl+Tab** next tab · **Alt+←/→** (Mac: **Cmd+[ / ]**) back/forward · **Shift+Delete** clear history ·
**Shift+O** bookmarks · **Ctrl+J** (Mac: **Cmd+Shift+J**) downloads.

**About extensions.** Support comes from the open-source (MIT) libraries
[electron-chrome-extensions](https://github.com/samuelmaddock/electron-browser-shell) and electron-chrome-web-store.
Most popular extensions work, but this is not Chrome: some extension features are missing (for example
keyboard shortcuts for extensions, Chrome sync, and anything an extension sets up only in
`chrome.runtime.onInstalled`). Web Store extensions are kept up to date automatically. They are stored in
the app's data folder under `Extensions`, and which ones are turned off is kept in `extensions.json`.

**About Google sign-in.** Google refuses to sign in browsers built on Electron ("This browser or app may
not be secure"). To get past that, the browser presents itself as Firefox on `accounts.google.com` only
(`setupSignIn` in `main.js` and `signin-preload.js`); every other site, including Gmail, sees Chrome.
Google can change its checks at any time, so this may stop working.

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
npm run dist:win     # on Windows → dist/My Browser Setup 0.1.0.exe
npm run dist:mac     # on a Mac   → dist/My Browser-0.1.0.dmg
npm run dist:linux   # on Linux   → dist/My Browser-0.1.0.AppImage and .deb
```

**Without owning all three computers:** put this folder in a GitHub repository. The included workflow
`.github/workflows/build-desktop.yml` builds all three installers on GitHub's machines. Run it from the
repository's **Actions** tab, then download the installers from the run's page.

**Code signing:** the installers are unsigned. Windows will show a SmartScreen warning ("More info → Run anyway")
and macOS will block the app until you right-click it and choose Open. For wider distribution you need a
Windows code-signing certificate and an Apple Developer ID; see https://www.electron.build/code-signing.

## iOS

Requires a Mac with Xcode 15 or newer.

```bash
brew install xcodegen
cd ios
xcodegen            # creates MyBrowser.xcodeproj
open MyBrowser.xcodeproj
```

In Xcode, select the **MyBrowser** target → **Signing & Capabilities** → choose your Team. Then pick a simulator
or a connected iPhone and press **Run** (⌘R).

- A free Apple ID can install the app on your own iPhone, but the install expires after 7 days.
- Sharing it through TestFlight or the App Store needs a paid Apple Developer account.

> This iOS code was written on a machine without Xcode, so it has **not been compiled yet**. If Xcode reports
> errors on the first build, they should be small; paste them back to Claude to fix.

## Customizing

| What | Desktop | iOS |
|---|---|---|
| App name | `APP_NAME` in `main.js`, `productName` in `package.json` | `appName` in `BrowserModel.swift`, `CFBundleDisplayName` in `project.yml` |
| Search engine | `SEARCH_URL` in `main.js` | `searchURL` in `BrowserModel.swift` |
| Home page | `HOME_PAGE` in `main.js` | — |
| App ID | `build.appId` in `package.json` | `PRODUCT_BUNDLE_IDENTIFIER` in `project.yml` |
| Icon | `desktop/build/icon.png` (1024×1024) | `ios/MyBrowser/Assets.xcassets/AppIcon.appiconset/icon.png` (1024×1024, no transparency) |
| Look | `desktop/ui/style.css` (colors at the top); dock size, wake distance and timing in `DOCK` in `main.js` | `DockColors` and `DockMetrics` in `ios/MyBrowser/ContentView.swift` |

## Keep it updated

A browser is only as secure as its engine. On desktop, update Electron regularly to get Chromium security fixes:
`npm install --save-dev electron@latest`, test the browser, then rebuild the installers. On iOS, WebKit updates
arrive with iOS updates, so no action is needed.

## Project layout

```
desktop/
  main.js          window, tabs, bookmarks, menus/shortcuts, permission prompts
  preload.js       the small, safe bridge between the UI and main.js
  ui/index.html    the floating dock (address, tabs, buttons)
  ui/ui.js         renders the browser state, sends clicks to main.js
  ui/style.css     browser look (follows the system's light/dark mode)
  ui/newtab.html   start page with favorites (ui/newtab.js renders them)
  build/icon.png   app icon
ios/
  project.yml                 XcodeGen project definition
  MyBrowser/MyBrowserApp.swift
  MyBrowser/BrowserModel.swift  tabs, navigation, bookmarks
  MyBrowser/ContentView.swift   all screens
  MyBrowser/Assets.xcassets     app icon, accent color
.github/workflows/build-desktop.yml   builds desktop installers on Windows, Mac and Linux
```
