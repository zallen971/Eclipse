import UIKit

// The status bar's text color, to match the color behind it.
//
// Eclipse paints the status bar's area (and iPhone Duo's side column) with the page's color, so a
// light page needs dark status text even in Dark Mode, and the reverse. SwiftUI has no setting for
// that on its own window, so this has the window's root view controller report the style set here.

enum StatusBar {
    private static var style: UIStatusBarStyle = .default
    private static var patched = Set<ObjectIdentifier>()

    @MainActor static func set(_ newStyle: UIStatusBarStyle) {
        style = newStyle
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let root = (windows.first { $0.isKeyWindow } ?? windows.first)?.rootViewController else { return }
        patch(type(of: root))
        root.setNeedsStatusBarAppearanceUpdate()
    }

    /// Makes `cls` (and only it) answer preferredStatusBarStyle with `style`.
    private static func patch(_ cls: AnyClass) {
        guard patched.insert(ObjectIdentifier(cls)).inserted else { return }
        let selector = #selector(getter: UIViewController.preferredStatusBarStyle)
        guard let method = class_getInstanceMethod(cls, selector) else { return }
        let answer: @convention(block) (UIViewController) -> UIStatusBarStyle = { _ in StatusBar.style }
        let imp = imp_implementationWithBlock(answer)
        // Add it to this class, or, if the class has its own already, replace that.
        if !class_addMethod(cls, selector, imp, method_getTypeEncoding(method)) {
            method_setImplementation(method, imp)
        }
    }
}
