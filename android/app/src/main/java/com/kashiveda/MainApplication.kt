package com.kashiveda

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.livekit.reactnative.LiveKitReactNative
import com.livekit.reactnative.audio.AudioType

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          add(com.kashiveda.thumbnail.VideoThumbnailPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    createNotificationChannels()
    LiveKitReactNative.setup(this, AudioType.CommunicationAudioType())
    loadReactNative(this)
  }

  private fun createNotificationChannels() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val notificationManager = getSystemService(NotificationManager::class.java) ?: return

      val channels = listOf(
        NotificationChannel(
          "puja_updates",
          "Ritual & Booking Updates",
          NotificationManager.IMPORTANCE_HIGH
        ).apply {
          description = "Important updates regarding your puja rituals, bookings, and pandit assignments"
          enableVibration(true)
        },
        NotificationChannel(
          "booking_reminders",
          "Booking Reminders",
          NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
          description = "Upcoming reminders for scheduled pujas and live sessions"
        },
        NotificationChannel(
          "astrology_insights",
          "Daily Vedic Astrology",
          NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
          description = "Daily horoscope, planetary transits, and Vedic astrological guidance"
        },
        NotificationChannel(
          "general_announcements",
          "General Announcements",
          NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
          description = "Platform announcements, festival greetings, and updates"
        }
      )

      notificationManager.createNotificationChannels(channels)
    }
  }
}
