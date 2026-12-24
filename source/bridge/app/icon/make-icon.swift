// Draws the Figma Bridge app icon with CoreGraphics and writes AppIcon.iconset PNGs.
// Run: swift make-icon.swift && iconutil -c icns AppIcon.iconset -o AppIcon.icns
// Concept: a suspension bridge (two towers, a deck, a sagging cable) between two connection nodes, on a deep indigo squircle.
import AppKit
import CoreGraphics

func render(size: Int) -> Data {
    let s = CGFloat(size)
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: s / 1024, y: s / 1024)

    func color(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
        CGColor(colorSpace: cs, components: [CGFloat((hex >> 16) & 255) / 255, CGFloat((hex >> 8) & 255) / 255, CGFloat(hex & 255) / 255, a])!
    }

    // macOS icon grid: 824pt squircle centered in 1024 with transparent margin
    let rect = CGRect(x: 100, y: 100, width: 824, height: 824)
    let squircle = CGPath(roundedRect: rect, cornerWidth: 185, cornerHeight: 185, transform: nil)

    // soft drop shadow under the tile
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 28, color: color(0x000000, 0.35))
    ctx.addPath(squircle); ctx.setFillColor(color(0x1b1650)); ctx.fillPath()
    ctx.restoreGState()

    // background gradient (indigo -> violet)
    ctx.saveGState()
    ctx.addPath(squircle); ctx.clip()
    let bg = CGGradient(colorsSpace: cs, colors: [color(0x2d2a8f), color(0x6a3df0), color(0xb25cf5)] as CFArray, locations: [0, 0.6, 1])!
    ctx.drawLinearGradient(bg, start: CGPoint(x: 160, y: 960), end: CGPoint(x: 900, y: 120), options: [])
    // glow at the upper left
    let glow = CGGradient(colorsSpace: cs, colors: [color(0xffffff, 0.28), color(0xffffff, 0)] as CFArray, locations: [0, 1])!
    ctx.drawRadialGradient(glow, startCenter: CGPoint(x: 330, y: 820), startRadius: 0, endCenter: CGPoint(x: 330, y: 820), endRadius: 460, options: [])
    ctx.restoreGState()

    // inner highlight rim
    ctx.saveGState()
    ctx.addPath(squircle); ctx.clip()
    ctx.addPath(squircle); ctx.setStrokeColor(color(0xffffff, 0.22)); ctx.setLineWidth(6); ctx.strokePath()
    ctx.restoreGState()

    // ---- bridge glyph ----
    let white = color(0xffffff)
    let deckY: CGFloat = 400
    let towerL: CGFloat = 330, towerR: CGFloat = 694, towerTop: CGFloat = 690

    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 16, color: color(0x1b1650, 0.45))
    ctx.setLineCap(.round); ctx.setLineJoin(.round)

    // main cable: from left anchor over tower tops (sagging between) to the right anchor
    ctx.setStrokeColor(white); ctx.setLineWidth(26)
    let cable = CGMutablePath()
    cable.move(to: CGPoint(x: 190, y: deckY + 20))
    cable.addQuadCurve(to: CGPoint(x: towerL, y: towerTop), control: CGPoint(x: 262, y: 520))
    cable.addQuadCurve(to: CGPoint(x: towerR, y: towerTop), control: CGPoint(x: 512, y: 420))
    cable.addQuadCurve(to: CGPoint(x: 834, y: deckY + 20), control: CGPoint(x: 762, y: 520))
    ctx.addPath(cable); ctx.strokePath()

    // hangers between cable and deck (between the towers)
    ctx.setLineWidth(14); ctx.setStrokeColor(color(0xffffff, 0.85))
    for x in stride(from: CGFloat(410), through: 614, by: 51) {
        // y on the quadratic between towers at parameter t
        let t = (x - towerL) / (towerR - towerL)
        let y = (1 - t) * (1 - t) * towerTop + 2 * (1 - t) * t * 420 + t * t * towerTop
        ctx.move(to: CGPoint(x: x, y: deckY + 14)); ctx.addLine(to: CGPoint(x: x, y: y)); ctx.strokePath()
    }

    // towers
    ctx.setStrokeColor(white); ctx.setLineWidth(40)
    ctx.move(to: CGPoint(x: towerL, y: deckY + 4)); ctx.addLine(to: CGPoint(x: towerL, y: towerTop + 6)); ctx.strokePath()
    ctx.move(to: CGPoint(x: towerR, y: deckY + 4)); ctx.addLine(to: CGPoint(x: towerR, y: towerTop + 6)); ctx.strokePath()

    // deck
    ctx.setLineWidth(34)
    ctx.move(to: CGPoint(x: 170, y: deckY)); ctx.addLine(to: CGPoint(x: 854, y: deckY)); ctx.strokePath()
    ctx.restoreGState()

    // connection nodes at both ends (the "bridge connects two things" idea): a mint node and a pink node
    func node(_ c: CGPoint, _ fill: UInt32) {
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -6), blur: 12, color: color(0x1b1650, 0.5))
        ctx.setFillColor(color(0xffffff)); ctx.fillEllipse(in: CGRect(x: c.x - 50, y: c.y - 50, width: 100, height: 100))
        ctx.restoreGState()
        ctx.setFillColor(color(fill)); ctx.fillEllipse(in: CGRect(x: c.x - 34, y: c.y - 34, width: 68, height: 68))
    }
    node(CGPoint(x: 190, y: 285), 0x1fd6a0)
    node(CGPoint(x: 834, y: 285), 0xff6b9d)

    // water ripples under the deck
    ctx.setLineCap(.round); ctx.setStrokeColor(color(0xffffff, 0.28)); ctx.setLineWidth(18)
    for (i, y) in [CGFloat(300), 248].enumerated() {
        let inset: CGFloat = i == 0 ? 330 : 400
        ctx.move(to: CGPoint(x: inset, y: y)); ctx.addLine(to: CGPoint(x: 1024 - inset, y: y)); ctx.strokePath()
    }

    let img = ctx.makeImage()!
    return NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])!
}

let dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("AppIcon.iconset")
try? FileManager.default.removeItem(at: dir)
try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
let entries: [(String, Int)] = [("16", 16), ("16@2x", 32), ("32", 32), ("32@2x", 64), ("128", 128), ("128@2x", 256),
                                ("256", 256), ("256@2x", 512), ("512", 512), ("512@2x", 1024)]
for (name, px) in entries { try! render(size: px).write(to: dir.appendingPathComponent("icon_\(name.replacingOccurrences(of: "@2x", with: ""))\(name.contains("@2x") ? "@2x" : "").png".replacingOccurrences(of: "icon_\(name.replacingOccurrences(of: "@2x", with: ""))", with: "icon_\(name.replacingOccurrences(of: "@2x", with: ""))x\(name.replacingOccurrences(of: "@2x", with: ""))"))) }
print("wrote iconset")
