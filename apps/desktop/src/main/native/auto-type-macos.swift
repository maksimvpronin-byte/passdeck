import AppKit
import ApplicationServices

struct Action: Decodable {
    let kind: String
    let value: String?
    let milliseconds: Int?
}

struct Request: Decodable {
    let actions: [Action]
    let ownerPid: Int32
}

func fail(_ code: String) -> Never {
    print(code)
    exit(1)
}

let maxInput = 512 * 1024
var input = Data()
do {
    while let chunk = try FileHandle.standardInput.read(upToCount: 16 * 1024), !chunk.isEmpty {
        guard chunk.count <= maxInput - input.count else { fail("INVALID_REQUEST") }
        input.append(chunk)
    }
} catch {
    fail("INVALID_REQUEST")
}
guard let request = try? JSONDecoder().decode(Request.self, from: input),
      request.ownerPid > 0, !request.actions.isEmpty, request.actions.count <= 256 else {
    fail("INVALID_REQUEST")
}
guard CGPreflightPostEventAccess(), AXIsProcessTrusted() else { fail("PERMISSION_REQUIRED") }
guard let targetPid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
      targetPid != request.ownerPid, targetPid != ProcessInfo.processInfo.processIdentifier else {
    fail("NO_TARGET_WINDOW")
}

let target = AXUIElementCreateApplication(targetPid)

func activeWindow() -> CFTypeRef? {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == targetPid else { return nil }
    var window: CFTypeRef?
    guard AXUIElementCopyAttributeValue(target, kAXFocusedWindowAttribute as CFString, &window) == .success else {
        return nil
    }
    return window
}

guard let initialWindow = activeWindow() else { fail("NO_TARGET_WINDOW") }

func checkWindow() {
    guard let current = activeWindow(), CFEqual(current, initialWindow) else { fail("TARGET_CHANGED") }
}

func key(_ code: CGKeyCode, text: [UInt16] = []) {
    checkWindow()
    for isDown in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: isDown) else {
            fail("EVENT_CREATION_FAILED")
        }
        event.flags = []
        if !text.isEmpty {
            text.withUnsafeBufferPointer {
                event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress)
            }
        }
        event.postToPid(targetPid)
    }
}

for action in request.actions {
    switch (action.kind, action.value) {
    case ("text", .some(let value)):
        for scalar in value.unicodeScalars { key(0, text: Array(String(scalar).utf16)) }
    case ("key", "TAB"):
        key(48)
    case ("key", "ENTER"):
        key(36)
    case ("delay", _):
        checkWindow()
        Thread.sleep(forTimeInterval: Double(min(5000, max(0, action.milliseconds ?? 0))) / 1000)
    default:
        fail("INVALID_ACTION")
    }
    Thread.sleep(forTimeInterval: 0.15)
}
// This acknowledges event dispatch, not what a third-party app did with the events.
print("EVENTS_DISPATCHED")
