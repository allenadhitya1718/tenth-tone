import AVFoundation
import CoreImage
import ExpoModulesCore
import UIKit

// "Share as video" for a clip (a live highlight or a voice clip, which are
// audio + a still cover): an H.264/AAC MP4 of the cover, fitted to 9:16 on a
// blurred, darkened copy of itself, with the FLYP logo and "@handle" in the
// corner (a watermark like TikTok's), for the length of the audio.
//
// The still is drawn once with UIKit into one pixel buffer, which is appended
// a few times a second; AAC audio is copied as-is (other formats are encoded
// to AAC). A 2-minute clip takes a few seconds.

struct RenderClipOptions: Record {
  @Field var audioUri: String = ""
  @Field var imageUri: String?
  @Field var logoUri: String?
  @Field var outUri: String = ""
  @Field var width: Int = 720
  @Field var height: Int = 1280
  @Field var title: String?
  @Field var handle: String?
}

enum ClipVideoRenderer {
  private static let fps: Int32 = 5
  private static let maxSeconds: Double = 5 * 60 // clips are at most 2 minutes
  private static let ciContext = CIContext()

  static func render(_ o: RenderClipOptions) async throws -> [String: Any] {
    let width = evenSize(o.width, fallback: 720)
    let height = evenSize(o.height, fallback: 1280)
    guard let audioURL = fileURL(o.audioUri), FileManager.default.fileExists(atPath: audioURL.path) else {
      throw Exception(name: "ERR_CLIP_AUDIO", description: "The audio file is missing")
    }
    guard let output = fileURL(o.outUri) else {
      throw Exception(name: "ERR_CLIP_OUTPUT", description: "outUri must be a file uri")
    }
    try? FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? FileManager.default.removeItem(at: output)

    // ----- audio -----
    let asset = AVURLAsset(url: audioURL)
    guard let audioTrack = try await asset.loadTracks(withMediaType: .audio).first else {
      throw Exception(name: "ERR_CLIP_AUDIO", description: "The file has no audio track")
    }
    let duration = try await asset.load(.duration)
    let seconds = CMTimeGetSeconds(duration)
    guard seconds.isFinite, seconds > 0 else {
      throw Exception(name: "ERR_CLIP_AUDIO", description: "Could not tell how long the audio is")
    }
    guard seconds <= maxSeconds else {
      throw Exception(name: "ERR_CLIP_TOO_LONG", description: "The clip is longer than 5 minutes")
    }
    let formats = try await audioTrack.load(.formatDescriptions)
    let sourceFormat = formats.first
    let isAAC = sourceFormat.map { CMFormatDescriptionGetMediaSubType($0) == kAudioFormatMPEG4AAC } ?? false

    // ----- the still -----
    let frame = composeFrame(width: width, height: height, o)
    guard let pixels = pixelBuffer(from: frame, width: width, height: height) else {
      throw Exception(name: "ERR_CLIP_IMAGE", description: "Could not draw the video frame")
    }

    // ----- reader / writer -----
    let reader: AVAssetReader
    do {
      reader = try AVAssetReader(asset: asset)
    } catch {
      throw Exception(name: "ERR_CLIP_AUDIO", description: "Could not read the audio: \(error.localizedDescription)")
    }
    let audioOut = AVAssetReaderTrackOutput(
      track: audioTrack,
      outputSettings: isAAC ? nil : [AVFormatIDKey: kAudioFormatLinearPCM]
    )
    audioOut.alwaysCopiesSampleData = false
    guard reader.canAdd(audioOut) else {
      throw Exception(name: "ERR_CLIP_AUDIO", description: "Could not read the audio track")
    }
    reader.add(audioOut)

    let writer: AVAssetWriter
    do {
      writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    } catch {
      throw Exception(name: "ERR_CLIP_EXPORT", description: "Could not create the video file: \(error.localizedDescription)")
    }
    writer.shouldOptimizeForNetworkUse = true

    let videoIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: width,
      AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 2_000_000,
        AVVideoExpectedSourceFrameRateKey: Int(fps),
        AVVideoMaxKeyFrameIntervalKey: Int(fps) * 2,
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoAllowFrameReorderingKey: false,
      ] as [String: Any],
    ])
    videoIn.expectsMediaDataInRealTime = false
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: videoIn, sourcePixelBufferAttributes: nil)
    guard writer.canAdd(videoIn) else {
      throw Exception(name: "ERR_CLIP_ENCODER", description: "Could not add the video track")
    }
    writer.add(videoIn)

    let audioIn: AVAssetWriterInput
    if isAAC, let sourceFormat {
      audioIn = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: sourceFormat)
    } else {
      let asbd = sourceFormat.flatMap { CMAudioFormatDescriptionGetStreamBasicDescription($0)?.pointee }
      let channels = min(max(Int(asbd?.mChannelsPerFrame ?? 1), 1), 2)
      let rate = asbd?.mSampleRate ?? 44_100
      audioIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVNumberOfChannelsKey: channels,
        AVSampleRateKey: rate > 0 ? min(rate, 48_000) : 44_100,
        AVEncoderBitRateKey: channels == 1 ? 96_000 : 128_000,
      ])
    }
    audioIn.expectsMediaDataInRealTime = false
    guard writer.canAdd(audioIn) else {
      throw Exception(name: "ERR_CLIP_AUDIO_FORMAT", description: "This audio cannot go into an MP4")
    }
    writer.add(audioIn)

    guard reader.startReading() else {
      throw Exception(name: "ERR_CLIP_AUDIO", description: reader.error?.localizedDescription ?? "Could not read the audio")
    }
    guard writer.startWriting() else {
      reader.cancelReading()
      throw Exception(name: "ERR_CLIP_EXPORT", description: writer.error?.localizedDescription ?? "Could not start writing")
    }
    writer.startSession(atSourceTime: .zero)

    // Frame times: 0, 1/fps, 2/fps, ... and the last one exactly at the end.
    let durationMs = Int64((seconds * 1000).rounded())
    let stepMs = Int64(1000 / fps)
    let lastIndex = Int64((Double(durationMs) / Double(stepMs)).rounded(.up))

    async let video: Bool = pumpFrames(adaptor: adaptor, input: videoIn, pixels: pixels, lastIndex: lastIndex, stepMs: stepMs, durationMs: durationMs)
    async let audio: Void = pumpAudio(audioOut, into: audioIn)
    let videoOk = await video
    await audio

    if !videoOk || reader.status == .failed || writer.status == .failed {
      writer.cancelWriting()
      reader.cancelReading()
      try? FileManager.default.removeItem(at: output)
      let why = writer.error?.localizedDescription ?? reader.error?.localizedDescription ?? "Export failed"
      throw Exception(name: "ERR_CLIP_EXPORT", description: why)
    }
    writer.endSession(atSourceTime: CMTime(value: durationMs, timescale: 1000))
    await writer.finishWriting()
    guard writer.status == .completed else {
      try? FileManager.default.removeItem(at: output)
      throw Exception(name: "ERR_CLIP_EXPORT", description: writer.error?.localizedDescription ?? "Export failed")
    }
    return ["uri": output.absoluteString, "durationMs": Double(durationMs)]
  }

  // ---------- pumps ----------

  private static func pumpFrames(
    adaptor: AVAssetWriterInputPixelBufferAdaptor,
    input: AVAssetWriterInput,
    pixels: CVPixelBuffer,
    lastIndex: Int64,
    stepMs: Int64,
    durationMs: Int64
  ) async -> Bool {
    let queue = DispatchQueue(label: "flyp.clipvideo.video")
    return await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
      var index: Int64 = 0
      var finished = false
      input.requestMediaDataWhenReady(on: queue) {
        if finished { return }
        while input.isReadyForMoreMediaData {
          if index > lastIndex {
            finished = true
            input.markAsFinished()
            done.resume(returning: true)
            return
          }
          let ms = min(index * stepMs, durationMs)
          if !adaptor.append(pixels, withPresentationTime: CMTime(value: ms, timescale: 1000)) {
            finished = true
            input.markAsFinished()
            done.resume(returning: false)
            return
          }
          index += 1
        }
      }
    }
  }

  private static func pumpAudio(_ output: AVAssetReaderOutput, into input: AVAssetWriterInput) async {
    let queue = DispatchQueue(label: "flyp.clipvideo.audio")
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      var finished = false
      input.requestMediaDataWhenReady(on: queue) {
        if finished { return }
        while input.isReadyForMoreMediaData {
          guard let buffer = output.copyNextSampleBuffer(), input.append(buffer) else {
            finished = true
            input.markAsFinished()
            done.resume()
            return
          }
        }
      }
    }
  }

  // ---------- the still ----------

  private static func composeFrame(width: Int, height: Int, _ o: RenderClipOptions) -> UIImage {
    let size = CGSize(width: width, height: height)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let cover = o.imageUri.flatMap(fileURL).flatMap { UIImage(contentsOfFile: $0.path) }
    let logo = o.logoUri.flatMap(fileURL).flatMap { UIImage(contentsOfFile: $0.path) }
    let w = CGFloat(width)
    let h = CGFloat(height)

    return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
      let cg = ctx.cgContext
      if let cover, cover.size.width > 0, cover.size.height > 0 {
        // Background: the cover filling the frame, blurred and darkened.
        if let blurred = blurredFill(cover, size: size) {
          blurred.draw(in: CGRect(origin: .zero, size: size))
        } else {
          UIColor.black.setFill()
          cg.fill(CGRect(origin: .zero, size: size))
        }
        UIColor(white: 0, alpha: 0.55).setFill()
        cg.fill(CGRect(origin: .zero, size: size))
        // Foreground: the whole cover, as large as fits.
        let box = CGRect(x: 0, y: h * 0.12, width: w, height: h * 0.68)
        cover.draw(in: containRect(cover.size, in: box))
      } else {
        // No cover: the branded card the app shows (FLYP waveform on navy).
        let colors = [UIColor(red: 0x13 / 255, green: 0x24 / 255, blue: 0x6e / 255, alpha: 1).cgColor,
                      UIColor(red: 0x08 / 255, green: 0x12 / 255, blue: 0x45 / 255, alpha: 1).cgColor] as CFArray
        if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
          cg.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 0, y: h), options: [])
        }
        if let logo, logo.size.width > 0 {
          let lw = w * 0.62
          let lh = lw * logo.size.height / logo.size.width
          logo.draw(in: CGRect(x: (w - lw) / 2, y: h * 0.40 - lh / 2, width: lw, height: lh))
        } else {
          drawWordmark(center: CGPoint(x: w / 2, y: h * 0.40), size: w * 0.16, alignLeft: false, alpha: 1)
        }
      }

      // Title, centred under the picture (2 lines at most).
      if let title = o.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        para.lineBreakMode = .byWordWrapping
        let font = UIFont.systemFont(ofSize: w * 0.05, weight: .bold)
        let attrs: [NSAttributedString.Key: Any] = [
          .font: font,
          .foregroundColor: UIColor.white,
          .paragraphStyle: para,
          .shadow: shadow(blur: 6),
        ]
        let margin = w * 0.08
        let rect = CGRect(x: margin, y: h * 0.84, width: w - 2 * margin, height: font.lineHeight * 2.2)
        NSAttributedString(string: title, attributes: attrs)
          .draw(with: rect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil)
      }

      // Watermark: logo + @handle, top-left, semi-opaque (like TikTok).
      let margin = w * 0.045
      let markW = w * 0.25
      var markBottom = margin
      if let logo, logo.size.width > 0 {
        let mh = markW * logo.size.height / logo.size.width
        cg.saveGState()
        cg.setShadow(offset: CGSize(width: 0, height: 2), blur: 6, color: UIColor(white: 0, alpha: 0.45).cgColor)
        logo.draw(in: CGRect(x: margin, y: margin, width: markW, height: mh), blendMode: .normal, alpha: 0.86)
        cg.restoreGState()
        markBottom = margin + mh
      } else {
        let s = w * 0.07
        drawWordmark(center: CGPoint(x: margin, y: margin + s * 0.6), size: s, alignLeft: true, alpha: 0.86)
        markBottom = margin + s * 1.2
      }
      var handle = o.handle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if handle.hasPrefix("@") { handle.removeFirst() }
      if !handle.isEmpty {
        let para = NSMutableParagraphStyle()
        para.lineBreakMode = .byTruncatingTail
        para.baseWritingDirection = .leftToRight
        let attrs: [NSAttributedString.Key: Any] = [
          .font: UIFont.systemFont(ofSize: w * 0.036, weight: .bold),
          .foregroundColor: UIColor(white: 1, alpha: 0.9),
          .paragraphStyle: para,
          .shadow: shadow(blur: 5),
        ]
        NSAttributedString(string: "@\(handle)", attributes: attrs)
          .draw(in: CGRect(x: margin + markW * 0.06, y: markBottom + w * 0.008, width: w * 0.6, height: w * 0.06))
      }
    }
  }

  private static func drawWordmark(center: CGPoint, size: CGFloat, alignLeft: Bool, alpha: CGFloat) {
    let attrs: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: size, weight: .heavy),
      .foregroundColor: UIColor(white: 1, alpha: alpha),
      .kern: size * 0.08,
      .shadow: shadow(blur: 6),
    ]
    let text = NSAttributedString(string: "FLYP", attributes: attrs)
    let s = text.size()
    let x = alignLeft ? center.x : center.x - s.width / 2
    text.draw(at: CGPoint(x: x, y: center.y - s.height / 2))
  }

  private static func shadow(blur: CGFloat) -> NSShadow {
    let s = NSShadow()
    s.shadowColor = UIColor(white: 0, alpha: 0.6)
    s.shadowOffset = CGSize(width: 0, height: 1.5)
    s.shadowBlurRadius = blur
    return s
  }

  // The cover drawn small (cover-fit, so EXIF orientation is applied by
  // UIKit), then Gaussian-blurred; drawn back up it reads as a soft fill.
  private static func blurredFill(_ image: UIImage, size: CGSize) -> UIImage? {
    let small = CGSize(width: max(1, (size.width / 8).rounded()), height: max(1, (size.height / 8).rounded()))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let thumb = UIGraphicsImageRenderer(size: small, format: format).image { _ in
      image.draw(in: coverRect(image.size, in: CGRect(origin: .zero, size: small)))
    }
    guard let cg = thumb.cgImage else { return nil }
    let extent = CGRect(origin: .zero, size: small)
    let blurred = CIImage(cgImage: cg).clampedToExtent().applyingGaussianBlur(sigma: 6).cropped(to: extent)
    guard let out = ciContext.createCGImage(blurred, from: extent) else { return nil }
    return UIImage(cgImage: out)
  }

  private static func coverRect(_ s: CGSize, in box: CGRect) -> CGRect {
    let scale = max(box.width / s.width, box.height / s.height)
    let w = s.width * scale
    let h = s.height * scale
    return CGRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
  }

  private static func containRect(_ s: CGSize, in box: CGRect) -> CGRect {
    let scale = min(box.width / s.width, box.height / s.height)
    let w = s.width * scale
    let h = s.height * scale
    return CGRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
  }

  private static func pixelBuffer(from image: UIImage, width: Int, height: Int) -> CVPixelBuffer? {
    guard let cg = image.cgImage else { return nil }
    let attrs: [String: Any] = [
      kCVPixelBufferCGImageCompatibilityKey as String: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
      kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
    ]
    var buffer: CVPixelBuffer?
    let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &buffer)
    guard status == kCVReturnSuccess, let buffer else { return nil }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    guard let context = CGContext(
      data: CVPixelBufferGetBaseAddress(buffer),
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    ) else { return nil }
    context.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
    return buffer
  }

  private static func fileURL(_ uri: String) -> URL? {
    if uri.hasPrefix("file://") { return URL(string: uri) }
    if uri.hasPrefix("/") { return URL(fileURLWithPath: uri) }
    return nil
  }

  private static func evenSize(_ v: Int, fallback: Int) -> Int {
    let n = (64...2160).contains(v) ? v : fallback
    return n - n % 2
  }
}
