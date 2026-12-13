import SwiftUI

// Where the dock goes on an iPhone with a folding display (iPhone Duo).
//
// Apple's guidance for iPhone Duo: controls sit on the side of the outer display, and on the
// inner display in landscape, to keep the height for content; the inner display in portrait
// keeps horizontal bars. Nothing important may sit in the fold while the phone is partly
// folded, or under a camera. The display describes these areas as reserved regions
// (iOS 27.1 and later): "division" for the fold, "occlusion" for cameras.
//
// On every other device, and before iOS 27.1, there are no regions to read, so this gives the
// usual layout: the dock at the bottom, across the whole width.

struct DockPlacement: Equatable {
    /// The edge the dock sits on, like the system bars on iPhone Duo. nil: at the bottom, as usual.
    var edge: HorizontalEdge?
    /// The part of the width the bottom dock, the centered search field and their panels may use
    /// (measured from the leading edge). While the phone is folded like a book, one side of the fold.
    var across: ClosedRange<CGFloat>
    /// The part of the height the side dock may use: clear of cameras on its edge and, while the
    /// phone is folded like a laptop, below the fold.
    var along: ClosedRange<CGFloat>
    /// While folded like a laptop: where the fold starts and ends (top and bottom).
    var foldTop: CGFloat?
    var foldBottom: CGFloat?
    /// The width of the side of the display the side dock is on (the whole width unless folded like a book).
    var sideRoom: CGFloat

    @MainActor init(_ geo: GeometryProxy) {
        let w = max(0, geo.size.width), h = max(0, geo.size.height)
        edge = nil
        across = 0...w
        along = 0...h
        foldTop = nil
        foldBottom = nil
        sideRoom = w
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }

        let (folds, covers) = Self.regions(geo)
        // A camera in a corner of the display: the outer display of iPhone Duo. (On other iPhones the
        // Dynamic Island is centered along an edge, and the iPad's window controls are excluded above.)
        let camera = covers.first { abs($0.midX - w / 2) > w / 4 && abs($0.midY - h / 2) > h / 4 }
        // The inner display has a fold, even while it's fully open (then it's inactive).
        let side = folds.isEmpty ? camera != nil : w > h
        if side {
            if let camera {
                edge = camera.midX < w / 2 ? .leading : .trailing      // the side the controls line up with
            } else {
                edge = geo.safeAreaInsets.leading > geo.safeAreaInsets.trailing ? .leading : .trailing
            }
        }

        // The fold, while the phone is partly folded.
        if let fold = folds.first(where: { $0.active })?.frame {
            if fold.height > fold.width {
                // Folded like a book: keep the dock on one side (the side with the controls).
                let leadingSide = 0...max(0, min(w, fold.minX))
                let trailingSide = min(w, max(0, fold.maxX))...w
                across = edge == .leading ? leadingSide : trailingSide
                sideRoom = across.upperBound - across.lowerBound
            } else {
                // Folded like a laptop: the side dock goes below the fold, panels stop at it.
                foldTop = max(0, fold.minY)
                foldBottom = min(h, fold.maxY)
            }
        }

        // Keep the side dock clear of cameras on its edge, and of a fold across the display.
        if let edge {
            let strip = edge == .leading ? CGRect(x: 0, y: 0, width: 90, height: h)
                                         : CGRect(x: w - 90, y: 0, width: 90, height: h)
            var top: CGFloat = 0, bottom = h
            for cover in covers where cover.intersects(strip) {
                if cover.midY < h / 2 { top = max(top, cover.maxY) } else { bottom = min(bottom, cover.minY) }
            }
            if let foldBottom { top = max(top, foldBottom) }
            along = min(top, h)...max(min(top, h), bottom)
        }
    }

    /// The display's reserved regions within this view, in its own coordinates (leading-based).
    private static func regions(_ geo: GeometryProxy) -> (folds: [(frame: CGRect, active: Bool)], covers: [CGRect]) {
        if #available(iOS 27.1, *) {
            let folds = geo.reservedRegions(kind: .division, options: .includeInactive)
                .map { (frame: $0.frame, active: $0.isActive) }
            let covers = geo.reservedRegions(kind: .occlusion).map { $0.frame }
            return (folds, covers)
        }
        return ([], [])
    }
}

extension View {
    /// Places the view in one part of the width, measured from the leading edge.
    func within(_ range: ClosedRange<CGFloat>) -> some View {
        frame(width: range.upperBound - range.lowerBound)
            .padding(.leading, range.lowerBound)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Places the view in one part of the height, measured from the top.
    func alongside(_ range: ClosedRange<CGFloat>) -> some View {
        frame(height: range.upperBound - range.lowerBound)
            .padding(.top, range.lowerBound)
            .frame(maxHeight: .infinity, alignment: .top)
    }
}
