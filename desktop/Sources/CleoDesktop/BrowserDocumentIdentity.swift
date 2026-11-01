import AppKit
import ApplicationServices

// Read-only document identity from the browser surface under the user's pointer.
// Never inspect page links or infer identity from OCR. No permission prompt.
enum BrowserDocumentIdentity {
    @MainActor static func url(for surface: HoverSurface, at point: CGPoint) -> String? {
        guard AXIsProcessTrusted(),
              let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, surface.id) as? [[String: Any]],
              let pid = windows.first?[kCGWindowOwnerPID as String] as? pid_t,
              let app = NSRunningApplication(processIdentifier: pid),
              ["com.apple.Safari", "com.google.Chrome", "com.microsoft.edgemac", "org.mozilla.firefox", "com.openai.codex"].contains(app.bundleIdentifier ?? ""),
              let primary = NSScreen.screens.first else { return nil }
        func attribute(_ node: AXUIElement, _ name: String) -> CFTypeRef? {
            var value: CFTypeRef?
            return AXUIElementCopyAttributeValue(node, name as CFString, &value) == .success ? value : nil
        }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.025)
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(root, Float(point.x), Float(primary.frame.maxY-point.y), &hit) == .success else { return nil }
        var node = hit, documentURL: URL?, matchedWindow = false
        let deadline = Date().addingTimeInterval(0.4)
        // Use the outermost web area in the hit's ancestry. An embedded Doc in an
        // unrelated page cannot select a matter; sibling tabs/pages are not read.
        for _ in 0..<40 {
            guard let current=node, Date()<deadline else { break }
            AXUIElementSetMessagingTimeout(current, 0.025)
            let role=attribute(current,kAXRoleAttribute) as? String
            if role == "AXWebArea" {
                let value=attribute(current,"AXURL")
                documentURL=(value as? URL) ?? (value as? String).flatMap(URL.init(string:))
            }
            if role == kAXWindowRole {
                guard let position=attribute(current,kAXPositionAttribute), let size=attribute(current,kAXSizeAttribute),
                      CFGetTypeID(position)==AXValueGetTypeID(), CFGetTypeID(size)==AXValueGetTypeID() else { return nil }
                var origin=CGPoint.zero, dimensions=CGSize.zero
                guard AXValueGetValue(position as! AXValue,.cgPoint,&origin), AXValueGetValue(size as! AXValue,.cgSize,&dimensions) else { return nil }
                let bounds=CGRect(x:origin.x,y:primary.frame.maxY-origin.y-dimensions.height,width:dimensions.width,height:dimensions.height)
                matchedWindow=abs(bounds.minX-surface.bounds.minX)<3 && abs(bounds.minY-surface.bounds.minY)<3
                    && abs(bounds.width-surface.bounds.width)<3 && abs(bounds.height-surface.bounds.height)<3
                break
            }
            guard let parent=attribute(current,kAXParentAttribute), CFGetTypeID(parent)==AXUIElementGetTypeID() else { break }
            node=(parent as! AXUIElement)
        }
        guard matchedWindow, let url=documentURL, url.scheme=="https", url.host=="docs.google.com", url.user==nil, url.password==nil,
              url.path.range(of:"^/document/d/[A-Za-z0-9_-]+(?:/|$)",options:.regularExpression) != nil else { return nil }
        return "https://docs.google.com"+url.path
    }
}
