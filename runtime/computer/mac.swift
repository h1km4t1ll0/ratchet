import AppKit
import ApplicationServices
import Foundation

// No global mouse, keyboard, clipboard, screenshots or shell. Act only on AX objects
// belonging to the selected process and window. Never activate another application.
func emit(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}
func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}
func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}
func string(_ element: AXUIElement, _ name: String) -> String {
    (attr(element, name) as? String) ?? ""
}
guard CommandLine.arguments.count == 2,
      let selected = NSRunningApplication.runningApplications(withBundleIdentifier: CommandLine.arguments[1]).first
else { fail("Open the selected app and specify its bundle ID.") }
guard AXIsProcessTrusted() else {
    fail("Enable Accessibility in macOS Privacy & Security to connect this Mac. Access is currently off.")
}
let pid = selected.processIdentifier
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1)
func belongs(_ el: AXUIElement) -> Bool {
    var owner: pid_t = -1
    return !selected.isTerminated && AXUIElementGetPid(el, &owner) == .success && owner == pid
}
func secure(_ el: AXUIElement) -> Bool {
    string(el, kAXSubroleAttribute).lowercased().contains("secure")
}
func window() -> AXUIElement? {
    guard !selected.isTerminated, let obj = attr(app,kAXFocusedWindowAttribute),
          CFGetTypeID(obj) == AXUIElementGetTypeID() else { return nil }
    return (obj as! AXUIElement)
}
var references: [AXUIElement] = []
var priorWindow: AXUIElement?
func inspect() -> String {
    references.removeAll()
    priorWindow = window()
    guard let root = priorWindow else {return "No window selected."}
    var queue = [root]
    var rows: [String] = []
    var i = 0
    while i < queue.count && i < 350 && references.count < 90 {
        let el = queue[i]
        i += 1
        guard belongs(el), !secure(el) else { continue }
        let role = string(el, kAXRoleAttribute)
        let fields = [kAXTitleAttribute, kAXDescriptionAttribute,kAXValueAttribute]
        let label = fields.lazy.map { string(el,$0) }.first { !$0.isEmpty } ?? ""
        if !label.isEmpty || ["AXButton","AXTextField","AXTextArea"].contains(role) {
            references.append(el)
            rows.append("\(references.count) \(role) \(label.prefix(90).replacingOccurrences(of:"\n",with:" "))")
        }
        if queue.count<350,let children=attr(el,kAXChildrenAttribute) as? [AXUIElement] {
            queue.append(contentsOf:children.prefix(350-queue.count))
        }
    }
    return String(rows.joined(separator:"\n").prefix(5600))
}
func run(_ input: String) -> String {
    if input == "inspect" { return inspect() }
    let parts = input.split(separator:" ",maxSplits:2)
    guard parts.count >= 2, let id=Int(parts[1]), id > 0, id <= references.count,
          let original = priorWindow, let current = window(), CFEqual(original,current)
    else { return "Inspect the current window first." }
    let el = references[id-1]
    guard belongs(el), !secure(el), let parent = attr(el,kAXWindowAttribute), CFEqual(original,parent)
    else { return "The element changed or is unavailable." }
    let status: AXError
    if parts[0]=="click" && parts.count==2 {
        status=AXUIElementPerformAction(el,kAXPressAction as CFString)
    } else if parts[0]=="fill" && parts.count==3 && ["AXTextField","AXTextArea"].contains(string(el,kAXRoleAttribute)) {
        status=AXUIElementSetAttributeValue(el,kAXValueAttribute as CFString,String(parts[2]) as CFString)
    } else { return "Unsupported action." }
    return status == .success ? inspect() : "macOS rejected the action."
}
emit("ready")
while let line=readLine() {
    guard let data=line.data(using:.utf8), let msg=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
        let input=msg["input"] as? String else {break}
    let result=run(input)
    guard let out=try? JSONSerialization.data(withJSONObject:["text":result]) else {break}
    emit(String(decoding:out,as:UTF8.self))
}
