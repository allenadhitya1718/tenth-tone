import AVFAudio
import ExpoModulesCore
import PushToTalk
import UIKit

// Background walkie-talkie on iPhone with Apple's Push to Talk framework
// (iOS 16+), the only App Review-safe way to play a friend's voice while FLYP
// is closed (client request, 3 Dec 2026: "he can listen even if he closes the
// app").
//
// How it fits together:
//   1. The person turns on "Listen in the background" for a chat. The JS side
//      (src/features/chat/walkie/ptt.ts) derives a fixed channel UUID for the
//      chat and calls joinChannel, which asks the system to join that Push to
//      Talk channel. The system shows FLYP's channel in its own PTT UI.
//   2. The system hands this file an ephemeral APNs token for the channel
//      (receivedEphemeralPushToken). JS stores it as push_tokens kind 'ptt'.
//   3. A friend talks: the server sends a push with apns-push-type
//      'pushtotalk' and topic 'com.flyp.social.voip-ptt', payload
//      { activeSpeaker, chat_id }. iOS launches or wakes FLYP in the
//      background and calls incomingPushResult, which MUST answer at once
//      (natively, JS may not be running yet) with the active speaker.
//   4. The system activates the audio session (didActivate). JS joins the
//      chat's Agora channel as audience with Agora's own audio session
//      handling switched off, and plays (usePttListener.ts). When the talk is
//      over JS clears the active speaker; the system deactivates the session
//      (didDeactivate) and JS leaves Agora.
//
// Only ONE Push to Talk channel can be joined on a phone at a time (a system
// rule). Joining a second chat leaves the first one here, before the join.
//
// Listening only: where the SDK allows (guarded iOS 17+) the channel is set to listen-only, so the system
// UI shows no talk button. On iOS 16 a talk press in the system UI is stopped
// straight away and reported to JS ("transmissionRequested").
//
// Everything is gated on the Info.plist flag FlypPushToTalk, which the config
// plugin (plugin/withFlypPtt.js) writes together with the Push to Talk
// entitlement and background mode. A build without them never touches the
// framework, so it cannot crash on a missing entitlement.

final class FlypPtt: NSObject, PTChannelManagerDelegate, PTChannelRestorationDelegate {
  static let shared = FlypPtt()

  static let infoPlistFlag = "FlypPushToTalk"
  private static let channelsKey = "flyp.ptt.channels"
  private static let tokenKey = "flyp.ptt.token"

  /// The build carries the entitlement (the plugin's Info.plist flag).
  static var enabled: Bool {
    (Bundle.main.object(forInfoDictionaryKey: infoPlistFlag) as? Bool) == true
  }

  // All state below is guarded by `lock`.
  private let lock = NSLock()
  private var manager: PTChannelManager?
  private var starting = false
  private var startError: String?
  private var managerWaiters: [(PTChannelManager?) -> Void] = []
  private var joinWaiters: [UUID: [Int: (String?) -> Void]] = [:]
  private var leaveWaiters: [UUID: [Int: (String?) -> Void]] = [:]
  private var waiterSeq = 0
  private var pendingJoin: (uuid: UUID, descriptor: PTChannelDescriptor)?
  private var audioActive = false
  private var transmitting = false
  private var lastSpeaker: String?
  private var lastChatId: String?
  // Events waiting for JavaScript; delivered live once it listens.
  private var pending: [[String: Any]] = []
  private var emitter: ((String, [String: Any]) -> Void)?

  private func locked<T>(_ fn: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return fn()
  }

  var emit: ((String, [String: Any]) -> Void)? {
    get { locked { emitter } }
    set { locked { emitter = newValue } }
  }

  // MARK: - Start

  /// Creates the channel manager. As early as possible (app launch): iOS
  /// relaunches the app in the background for a PTT push and restores the
  /// joined channel through this. Safe to call more than once.
  func start() {
    guard Self.enabled else { return }
    if !Thread.isMainThread {
      DispatchQueue.main.async { self.start() }
      return
    }
    let go: Bool = locked {
      if manager != nil || starting { return false }
      starting = true
      startError = nil
      return true
    }
    if !go { return }
    PTChannelManager.channelManager(delegate: self, restorationDelegate: self) { [weak self] m, error in
      guard let self = self else { return }
      let waiters: [(PTChannelManager?) -> Void] = self.locked {
        self.manager = m
        self.starting = false
        self.startError = m == nil ? (error?.localizedDescription ?? "unavailable") : nil
        let w = self.managerWaiters
        self.managerWaiters = []
        return w
      }
      DispatchQueue.main.async {
        for w in waiters { w(m) }
      }
    }
  }

  /// Runs `fn` on the main queue with the manager (nil when unavailable).
  private func withManager(_ fn: @escaping (PTChannelManager?) -> Void) {
    guard Self.enabled else {
      DispatchQueue.main.async { fn(nil) }
      return
    }
    let now: PTChannelManager?? = locked {
      if let m = manager { return .some(m) }
      if startError != nil && !starting { return .some(nil) }
      managerWaiters.append(fn)
      return .none
    }
    if let m = now {
      DispatchQueue.main.async { fn(m) }
    } else {
      start()
    }
  }

  /// A manager whose creation failed (e.g. no entitlement in the profile)
  /// is retried on the next call.
  func retryIfFailed() {
    let failed: Bool = locked { manager == nil && !starting && startError != nil }
    if failed { start() }
  }

  // MARK: - Saved channels (for restoration after a relaunch)

  private func savedChannels() -> [String: [String: String]] {
    (UserDefaults.standard.dictionary(forKey: Self.channelsKey) as? [String: [String: String]]) ?? [:]
  }

  private func saved(_ uuid: UUID) -> [String: String]? {
    savedChannels()[uuid.uuidString.lowercased()]
  }

  private func save(_ uuid: UUID, _ info: [String: String]?) {
    var all = savedChannels()
    all[uuid.uuidString.lowercased()] = info
    UserDefaults.standard.set(all, forKey: Self.channelsKey)
  }

  private static func imageFile(_ uuid: UUID) -> URL? {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
      .appendingPathComponent("flyp-ptt-\(uuid.uuidString.lowercased()).png")
  }

  private static func cachedImage(_ uuid: UUID) -> UIImage? {
    guard let f = imageFile(uuid) else { return nil }
    return UIImage(contentsOfFile: f.path)
  }

  /// Square, small: the system UI shows it as a round avatar.
  private static func thumbnail(_ image: UIImage) -> UIImage {
    let side: CGFloat = 256
    let scale = max(side / max(image.size.width, 1), side / max(image.size.height, 1))
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { _ in
      image.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
    }
  }

  /// Loads the chat picture (file path, file:// or http(s), 4 s at most),
  /// caches a small copy for restoration and calls back on the main queue.
  private func loadImage(_ uuid: UUID, _ url: String?, _ done: @escaping (UIImage?) -> Void) {
    let finish: (UIImage?) -> Void = { img in
      var out: UIImage?
      if let img = img {
        let t = Self.thumbnail(img)
        if let f = Self.imageFile(uuid), let data = t.pngData() { try? data.write(to: f) }
        out = t
      } else if let f = Self.imageFile(uuid) {
        try? FileManager.default.removeItem(at: f)
      }
      DispatchQueue.main.async { done(out) }
    }
    guard let s = url, !s.isEmpty else { return finish(nil) }
    if s.hasPrefix("/") { return finish(UIImage(contentsOfFile: s)) }
    guard let u = URL(string: s) else { return finish(nil) }
    if u.isFileURL { return finish(UIImage(contentsOfFile: u.path)) }
    var req = URLRequest(url: u)
    req.timeoutInterval = 4
    URLSession.shared.dataTask(with: req) { data, _, _ in
      finish(data.flatMap { UIImage(data: $0) })
    }.resume()
  }

  // MARK: - Events for JavaScript

  private func send(_ name: String, _ body: [String: Any]) {
    let deliver: ((String, [String: Any]) -> Void)? = locked {
      if let e = emitter { return e }
      // The token is read on demand (getState); everything else is kept.
      if name == "pushToken" { return nil }
      var e = body
      e["event"] = name
      pending.append(e)
      if pending.count > 30 { pending.removeFirst(pending.count - 30) }
      return nil
    }
    deliver?(name, body)
  }

  func takePending() -> [[String: Any]] {
    locked {
      let p = pending
      pending = []
      return p
    }
  }

  func state() -> [String: Any] {
    let active = locked { manager?.activeChannelUUID }
    let info = active.flatMap { saved($0) }
    let out: [String: Any] = locked {
      [
        "supported": Self.enabled,
        "ready": manager != nil,
        "error": startError ?? NSNull(),
        "activeChannel": active?.uuidString.lowercased() ?? NSNull(),
        "chatId": info?["chatId"] ?? NSNull(),
        "chatName": info?["name"] ?? NSNull(),
        "ownerId": info?["ownerId"] ?? NSNull(),
        "pushToken": UserDefaults.standard.string(forKey: Self.tokenKey) ?? NSNull(),
        "audioActive": audioActive,
        "transmitting": transmitting,
        "activeSpeaker": lastSpeaker ?? NSNull(),
        "lastChatId": lastChatId ?? NSNull(),
      ]
    }
    return out
  }

  // MARK: - Waiters

  private func addWaiter(
    _ table: ReferenceWritableKeyPath<FlypPtt, [UUID: [Int: (String?) -> Void]]>,
    _ uuid: UUID,
    timeout: Double,
    _ fn: @escaping (String?) -> Void
  ) {
    let id: Int = locked {
      waiterSeq += 1
      self[keyPath: table][uuid, default: [:]][waiterSeq] = fn
      return waiterSeq
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
      guard let self = self else { return }
      let w: ((String?) -> Void)? = self.locked { self[keyPath: table][uuid]?.removeValue(forKey: id) }
      w?("timeout")
    }
  }

  private func settle(_ table: ReferenceWritableKeyPath<FlypPtt, [UUID: [Int: (String?) -> Void]]>, _ uuid: UUID, _ error: String?) {
    let ws: [(String?) -> Void] = locked {
      let w = self[keyPath: table][uuid].map { Array($0.values) } ?? []
      self[keyPath: table][uuid] = nil
      return w
    }
    for w in ws { w(error) }
  }

  // MARK: - From JavaScript

  /// Joins the chat's channel (the app must be in the foreground). Leaves
  /// another joined channel first: only one can be active on a phone.
  /// Calls back with nil on success, or an error message.
  func join(uuid: UUID, name: String, imageURL: String?, info: [String: String], _ done: @escaping (String?) -> Void) {
    retryIfFailed()
    withManager { [weak self] m in
      guard let self = self else { return }
      guard let m = m else {
        done(self.locked { self.startError } ?? "unsupported")
        return
      }
      var meta = info
      meta["name"] = name
      // Saved before the request: a relaunch may restore it at any moment.
      self.save(uuid, meta)
      self.loadImage(uuid, imageURL) { image in
        let descriptor = PTChannelDescriptor(name: name, image: image)
        if m.activeChannelUUID == uuid {
          // Already joined: just refresh the name and picture.
          m.setChannelDescriptor(descriptor, channelUUID: uuid) { _ in }
          done(nil)
          return
        }
        self.addWaiter(\.joinWaiters, uuid, timeout: 20, done)
        if let other = m.activeChannelUUID {
          self.locked { self.pendingJoin = (uuid, descriptor) }
          m.leaveChannel(channelUUID: other)
        } else {
          m.requestJoinChannel(channelUUID: uuid, descriptor: descriptor)
        }
      }
    }
  }

  func leave(uuid: UUID, _ done: @escaping (String?) -> Void) {
    withManager { [weak self] m in
      guard let self = self else { return }
      guard let m = m, m.activeChannelUUID == uuid else {
        // Not joined (or never could be): just forget it.
        self.save(uuid, nil)
        if let f = Self.imageFile(uuid) { try? FileManager.default.removeItem(at: f) }
        done(nil)
        return
      }
      self.addWaiter(\.leaveWaiters, uuid, timeout: 10, done)
      m.leaveChannel(channelUUID: uuid)
    }
  }

  /// The person talking now in the joined channel, or nil when the talk is
  /// over: the system then deactivates the audio session (didDeactivate).
  func setActiveSpeaker(_ name: String?) {
    withManager { [weak self] m in
      guard let self = self, let m = m, let uuid = m.activeChannelUUID else { return }
      self.locked { self.lastSpeaker = name }
      let participant = name.map { PTParticipant(name: $0, image: nil) }
      m.setActiveRemoteParticipant(participant, channelUUID: uuid) { _ in }
    }
  }

  func setTransmitting(_ on: Bool) {
    withManager { m in
      guard let m = m, let uuid = m.activeChannelUUID else { return }
      if on {
        m.requestBeginTransmitting(channelUUID: uuid)
      } else {
        m.stopTransmitting(channelUUID: uuid)
      }
    }
  }

  // MARK: - Audio session

  /// PTT activates the session itself; the category only has to be right
  /// before it does. Agora plays into it with its own session handling off.
  private func prepareAudioSession() {
    let s = AVAudioSession.sharedInstance()
    if s.category == .playAndRecord { return }
    try? s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
  }

  // MARK: - PTChannelManagerDelegate

  func channelManager(_ channelManager: PTChannelManager, didJoinChannel channelUUID: UUID, reason: PTChannelJoinReason) {
    let info = saved(channelUUID)
    if #available(iOS 17.0, *) {
      // Listening only: no talk button in the system UI.
      channelManager.setTransmissionMode(.listenOnly, channelUUID: channelUUID) { _ in }
    }
    settle(\.joinWaiters, channelUUID, nil)
    send("joined", [
      "channelUUID": channelUUID.uuidString.lowercased(),
      "chatId": info?["chatId"] ?? NSNull(),
      "reason": reason == .channelRestoration ? "restored" : "requested",
    ])
  }

  func channelManager(_ channelManager: PTChannelManager, failedToJoinChannel channelUUID: UUID, error: Error) {
    if channelManager.activeChannelUUID != channelUUID { save(channelUUID, nil) }
    settle(\.joinWaiters, channelUUID, error.localizedDescription)
    send("error", [
      "op": "join",
      "channelUUID": channelUUID.uuidString.lowercased(),
      "message": error.localizedDescription,
    ])
  }

  func channelManager(_ channelManager: PTChannelManager, didLeaveChannel channelUUID: UUID, reason: PTChannelLeaveReason) {
    let info = saved(channelUUID)
    save(channelUUID, nil)
    if let f = Self.imageFile(channelUUID) { try? FileManager.default.removeItem(at: f) }
    // The channel's token dies with it; JS gets it to delete the stored row.
    let oldToken = UserDefaults.standard.string(forKey: Self.tokenKey)
    UserDefaults.standard.removeObject(forKey: Self.tokenKey)
    let next: (uuid: UUID, descriptor: PTChannelDescriptor)? = locked {
      let p = pendingJoin
      pendingJoin = nil
      lastSpeaker = nil
      return p
    }
    settle(\.leaveWaiters, channelUUID, nil)
    let why: String
    switch reason {
    case .userRequest: why = "user"
    case .developerRequest: why = "app"
    default: why = "system"
    }
    send("left", [
      "channelUUID": channelUUID.uuidString.lowercased(),
      "chatId": info?["chatId"] ?? NSNull(),
      "ownerId": info?["ownerId"] ?? NSNull(),
      "token": oldToken ?? NSNull(),
      // Replaced by another chat: the app did it, JS already knows.
      "replaced": next != nil,
      "reason": why,
    ])
    if let n = next {
      channelManager.requestJoinChannel(channelUUID: n.uuid, descriptor: n.descriptor)
    }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToLeaveChannel channelUUID: UUID, error: Error) {
    let next: (uuid: UUID, descriptor: PTChannelDescriptor)? = locked {
      let p = pendingJoin
      pendingJoin = nil
      return p
    }
    settle(\.leaveWaiters, channelUUID, error.localizedDescription)
    // A join that had to leave this channel first cannot go ahead either.
    if let n = next {
      save(n.uuid, nil)
      settle(\.joinWaiters, n.uuid, error.localizedDescription)
    }
    send("error", [
      "op": "leave",
      "channelUUID": channelUUID.uuidString.lowercased(),
      "message": error.localizedDescription,
    ])
  }

  func channelManager(_ channelManager: PTChannelManager, receivedEphemeralPushToken pushToken: Data) {
    let token = pushToken.map { String(format: "%02x", $0) }.joined()
    let previous = UserDefaults.standard.string(forKey: Self.tokenKey)
    UserDefaults.standard.set(token, forKey: Self.tokenKey)
    send("pushToken", [
      "token": token,
      "previousToken": previous.flatMap { $0 == token ? nil : $0 } ?? NSNull(),
      "channelUUID": channelManager.activeChannelUUID?.uuidString.lowercased() ?? NSNull(),
    ])
  }

  func incomingPushResult(channelManager: PTChannelManager, channelUUID: UUID, pushPayload: [String: Any]) -> PTPushResult {
    // Must answer right away: no network, no JS, nothing slow here.
    let info = saved(channelUUID)
    let chatId = (pushPayload["chat_id"] as? String) ?? info?["chatId"]
    let leave = (pushPayload["leave_channel"] as? Bool) == true || (pushPayload["action"] as? String) == "leave"
    if leave {
      send("incomingPush", [
        "channelUUID": channelUUID.uuidString.lowercased(),
        "chatId": chatId ?? NSNull(),
        "leave": true,
      ])
      return .leaveChannel
    }
    let raw = (pushPayload["activeSpeaker"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let speaker = raw.isEmpty ? "FLYP" : String(raw.prefix(60))
    // Epoch ms, as a number or a string (walkie-ping sends String(Date.now())).
    let sentAt = (pushPayload["sent_at"] as? NSNumber)?.doubleValue
      ?? (pushPayload["sent_at"] as? String).flatMap { Double($0) }
    prepareAudioSession()
    locked {
      lastSpeaker = speaker
      lastChatId = chatId
    }
    send("incomingPush", [
      "channelUUID": channelUUID.uuidString.lowercased(),
      "chatId": chatId ?? NSNull(),
      // The chat this channel was joined for; differs only if the server
      // pushed another chat's talk to this phone's token.
      "channelChatId": info?["chatId"] ?? NSNull(),
      "activeSpeaker": speaker,
      "sentAt": sentAt ?? NSNull(),
      "receivedAt": Date().timeIntervalSince1970 * 1000,
    ])
    return .activeRemoteParticipant(PTParticipant(name: speaker, image: nil))
  }

  func channelManager(_ channelManager: PTChannelManager, channelUUID: UUID, didBeginTransmittingFrom source: PTChannelTransmitRequestSource) {
    locked { transmitting = true }
    if source != .developerRequest {
      // A talk press in the system UI (iOS 16, where the channel cannot be
      // listen-only). FLYP has no background talking yet: stop it at once.
      channelManager.stopTransmitting(channelUUID: channelUUID)
      send("transmissionRequested", ["channelUUID": channelUUID.uuidString.lowercased()])
    }
  }

  func channelManager(_ channelManager: PTChannelManager, channelUUID: UUID, didEndTransmittingFrom source: PTChannelTransmitRequestSource) {
    locked { transmitting = false }
    send("transmissionEnded", ["channelUUID": channelUUID.uuidString.lowercased()])
  }

  func channelManager(_ channelManager: PTChannelManager, failedToBeginTransmittingInChannel channelUUID: UUID, error: Error) {
    locked { transmitting = false }
  }

  func channelManager(_ channelManager: PTChannelManager, failedToStopTransmittingInChannel channelUUID: UUID, error: Error) {}

  func channelManager(_ channelManager: PTChannelManager, didActivate audioSession: AVAudioSession) {
    let active = channelManager.activeChannelUUID
    let info = active.flatMap { saved($0) }
    let (tx, chat): (Bool, String?) = locked {
      audioActive = true
      return (transmitting, lastChatId)
    }
    send("audioActivated", [
      "channelUUID": active?.uuidString.lowercased() ?? NSNull(),
      "chatId": chat ?? info?["chatId"] ?? NSNull(),
      "transmitting": tx,
    ])
  }

  func channelManager(_ channelManager: PTChannelManager, didDeactivate audioSession: AVAudioSession) {
    locked {
      audioActive = false
      lastSpeaker = nil
    }
    send("audioDeactivated", ["channelUUID": channelManager.activeChannelUUID?.uuidString.lowercased() ?? NSNull()])
  }

  // MARK: - PTChannelRestorationDelegate

  func channelDescriptor(restoredChannelUUID channelUUID: UUID) -> PTChannelDescriptor {
    // Synchronous and quick: the saved name and the cached picture only.
    PTChannelDescriptor(name: saved(channelUUID)?["name"] ?? "FLYP", image: Self.cachedImage(channelUUID))
  }
}

public class FlypPttModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FlypPtt")

    Events(
      "pushToken", "joined", "left", "incomingPush", "audioActivated", "audioDeactivated",
      "transmissionRequested", "transmissionEnded", "error"
    )

    OnCreate {
      FlypPtt.shared.start()
    }

    OnStartObserving {
      FlypPtt.shared.emit = { [weak self] name, body in
        self?.sendEvent(name, body)
      }
    }

    OnStopObserving {
      FlypPtt.shared.emit = nil
    }

    Function("isSupported") { () -> Bool in
      FlypPtt.enabled
    }

    Function("getState") { () -> [String: Any] in
      FlypPtt.shared.state()
    }

    Function("takePending") { () -> [[String: Any]] in
      FlypPtt.shared.takePending()
    }

    AsyncFunction("joinChannel") { (channelUUID: String, name: String, imageURL: String?, chatId: String?, ownerId: String?) async throws -> Bool in
      guard FlypPtt.enabled else { throw Exception(name: "PttUnsupported", description: "Push to Talk is not in this build") }
      guard let uuid = UUID(uuidString: channelUUID) else {
        throw Exception(name: "PttBadChannel", description: "Not a UUID: \(channelUUID)")
      }
      var info: [String: String] = [:]
      if let c = chatId { info["chatId"] = c }
      if let o = ownerId { info["ownerId"] = o }
      let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
      let error: String? = await withCheckedContinuation { cont in
        FlypPtt.shared.join(uuid: uuid, name: title.isEmpty ? "FLYP" : String(title.prefix(60)), imageURL: imageURL, info: info) {
          cont.resume(returning: $0)
        }
      }
      if let e = error { throw Exception(name: "PttJoinFailed", description: e) }
      return true
    }

    AsyncFunction("leaveChannel") { (channelUUID: String) async throws -> Bool in
      guard FlypPtt.enabled, let uuid = UUID(uuidString: channelUUID) else { return false }
      let error: String? = await withCheckedContinuation { cont in
        FlypPtt.shared.leave(uuid: uuid) { cont.resume(returning: $0) }
      }
      if let e = error { throw Exception(name: "PttLeaveFailed", description: e) }
      return true
    }

    Function("setActiveSpeaker") { (name: String?) in
      FlypPtt.shared.setActiveSpeaker(name)
    }

    Function("setTransmitting") { (on: Bool) in
      FlypPtt.shared.setTransmitting(on)
    }
  }
}

public class FlypPttAppDelegate: ExpoAppDelegateSubscriber {
  // As early as possible: a PTT push that launched the app must find the
  // channel manager (and its restored channel) already there.
  public func subscriberDidRegister() {
    FlypPtt.shared.start()
  }

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    FlypPtt.shared.start()
    return true
  }
}
