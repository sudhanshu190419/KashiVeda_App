package com.kashiveda.thumbnail

import android.graphics.Bitmap
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import kotlin.math.max

class VideoThumbnailModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "VideoThumbnailModule"

    @ReactMethod
    fun getThumbnail(videoUriString: String, options: ReadableMap, promise: Promise) {
        Thread {
            val retriever = MediaMetadataRetriever()
            var tempVideoFile: File? = null
            try {
                val uri = Uri.parse(videoUriString)
                val scheme = uri.scheme
                if (scheme == null || scheme == "file") {
                    val path = uri.path ?: videoUriString
                    retriever.setDataSource(path)
                } else if (scheme == "content") {
                    retriever.setDataSource(reactContext, uri)
                } else if (scheme == "http" || scheme == "https") {
                    try {
                        val tempDir = File(reactContext.cacheDir, "temp_videos").apply { mkdirs() }
                        tempVideoFile = File(tempDir, "temp_${UUID.randomUUID()}.mp4")
                        java.net.URL(videoUriString).openStream().use { input ->
                            FileOutputStream(tempVideoFile).use { output ->
                                input.copyTo(output)
                            }
                        }
                        retriever.setDataSource(tempVideoFile.absolutePath)
                    } catch (netEx: Exception) {
                        try {
                            retriever.setDataSource(videoUriString, HashMap())
                        } catch (_: Exception) {
                            promise.reject("DOWNLOAD_FAILED", "Failed to download or stream remote video: ${netEx.message}", netEx)
                            return@Thread
                        }
                    }
                } else {
                    retriever.setDataSource(videoUriString, HashMap())
                }

                // Determine duration and clamped target frame timestamp
                val durationStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                val durationMs = durationStr?.toLongOrNull() ?: 0L

                val requestedTimeMs = if (options.hasKey("timeMs")) options.getInt("timeMs").toLong() else 1000L
                val targetTimeMs = if (durationMs in 1..requestedTimeMs) {
                    durationMs / 2
                } else {
                    requestedTimeMs
                }
                val timeUs = max(0L, targetTimeMs * 1000L)

                // Extract frame
                val maxW = if (options.hasKey("maxWidth")) options.getInt("maxWidth") else 640
                val maxH = if (options.hasKey("maxHeight")) options.getInt("maxHeight") else 640

                var rawBitmap: Bitmap? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 && maxW > 0 && maxH > 0) {
                    try {
                        retriever.getScaledFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, maxW, maxH)
                    } catch (_: Exception) {
                        null
                    } ?: retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                } else {
                    retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                }

                if (rawBitmap == null) {
                    // Fallback to closest frame if sync frame extraction returns null
                    rawBitmap = retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST)
                }

                if (rawBitmap == null) {
                    promise.reject("EXTRACTION_FAILED", "Could not extract video frame from: $videoUriString")
                    return@Thread
                }

                // Downscale if still exceeds bounds while strictly preserving aspect ratio
                var processedBitmap = rawBitmap
                val currentW = rawBitmap.width
                val currentH = rawBitmap.height
                if (currentW > maxW || currentH > maxH) {
                    val ratio = currentW.toFloat() / currentH.toFloat()
                    val targetW: Int
                    val targetH: Int
                    if (ratio >= 1.0f) {
                        targetW = maxW
                        targetH = (maxW / ratio).toInt().coerceAtLeast(1)
                    } else {
                        targetH = maxH
                        targetW = (maxH * ratio).toInt().coerceAtLeast(1)
                    }
                    val scaled = Bitmap.createScaledBitmap(rawBitmap, targetW, targetH, true)
                    if (scaled != rawBitmap) {
                        rawBitmap.recycle()
                        processedBitmap = scaled
                    }
                }

                // Correct orientation from video metadata
                val rotationStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
                val rotation = rotationStr?.toIntOrNull() ?: 0
                val orientedBitmap = if (rotation != 0) {
                    val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
                    val rotated = Bitmap.createBitmap(
                        processedBitmap,
                        0,
                        0,
                        processedBitmap.width,
                        processedBitmap.height,
                        matrix,
                        true
                    )
                    if (rotated != processedBitmap) {
                        processedBitmap.recycle()
                    }
                    rotated
                } else {
                    processedBitmap
                }

                // Compress to JPEG (< 300 KB) and write to cache
                val quality = if (options.hasKey("quality")) options.getInt("quality").coerceIn(10, 100) else 80
                val outputDir = File(reactContext.cacheDir, "thumbnails").apply { mkdirs() }
                val outputFile = File(outputDir, "thumb_${UUID.randomUUID()}.jpg")

                FileOutputStream(outputFile).use { out ->
                    orientedBitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
                    out.flush()
                }

                val map: WritableMap = Arguments.createMap().apply {
                    putString("path", "file://" + outputFile.absolutePath)
                    putInt("width", orientedBitmap.width)
                    putInt("height", orientedBitmap.height)
                    putDouble("size", outputFile.length().toDouble())
                }

                orientedBitmap.recycle()
                promise.resolve(map)
            } catch (e: Exception) {
                promise.reject("THUMBNAIL_ERROR", e.message ?: "Failed to generate thumbnail", e)
            } finally {
                try {
                    tempVideoFile?.delete()
                } catch (_: Exception) {}
                try {
                    retriever.release()
                } catch (_: IOException) {}
            }
        }.start()
    }
}

