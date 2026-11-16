import Foundation
import AVFoundation
import UIKit

@objc(VideoThumbnailModule)
class VideoThumbnailModule: NSObject {

  @objc(getThumbnail:options:resolver:rejecter:)
  func getThumbnail(videoUriString: String,
                    options: [String: Any],
                    resolve: @escaping RCTPromiseResolveBlock,
                    reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let url: URL?
      if videoUriString.hasPrefix("file://") {
        url = URL(string: videoUriString)
      } else if videoUriString.hasPrefix("/") {
        url = URL(fileURLWithPath: videoUriString)
      } else {
        url = URL(string: videoUriString)
      }

      guard let validUrl = url else {
        reject("INVALID_URL", "Could not parse video URL: \(videoUriString)", nil)
        return
      }

      let asset = AVURLAsset(url: validUrl)
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.requestedTimeToleranceBefore = .zero
      generator.requestedTimeToleranceAfter = .zero

      let maxW = (options["maxWidth"] as? CGFloat) ?? 640.0
      let maxH = (options["maxHeight"] as? CGFloat) ?? 640.0
      generator.maximumSize = CGSize(width: maxW, height: maxH)

      let requestedTimeMs = (options["timeMs"] as? Double) ?? 1000.0
      let durationSeconds = CMTimeGetSeconds(asset.duration)
      let targetSeconds: Double
      if durationSeconds > 0 && durationSeconds < (requestedTimeMs / 1000.0) {
        targetSeconds = durationSeconds / 2.0
      } else {
        targetSeconds = requestedTimeMs / 1000.0
      }

      let time = CMTime(seconds: max(0.0, targetSeconds), preferredTimescale: 600)

      do {
        let cgImage = try generator.copyCGImage(at: time, actualTime: nil)
        let uiImage = UIImage(cgImage: cgImage)

        let quality = CGFloat((options["quality"] as? Double) ?? 80.0) / 100.0
        guard let jpegData = uiImage.jpegData(compressionQuality: quality) else {
          reject("COMPRESSION_FAILED", "Failed to compress image to JPEG", nil)
          return
        }

        let tempDir = NSTemporaryDirectory()
        let filename = "thumb_\(UUID().uuidString).jpg"
        let fileURL = URL(fileURLWithPath: tempDir).appendingPathComponent(filename)

        try jpegData.write(to: fileURL)

        let result: [String: Any] = [
          "path": fileURL.absoluteString,
          "width": uiImage.size.width,
          "height": uiImage.size.height,
          "size": jpegData.count
        ]
        resolve(result)
      } catch {
        reject("THUMBNAIL_ERROR", error.localizedDescription, error)
      }
    }
  }

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }
}

