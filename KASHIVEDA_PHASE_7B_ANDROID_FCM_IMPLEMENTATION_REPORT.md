# KASHIVEDA — PHASE 7B: ANDROID FIREBASE / FCM NATIVE INTEGRATION REPORT

**Implementation Date:** November 18, 2026  
**Target Platform:** **Android Only** (iOS & APNs strictly excluded)  
**Package Name:** `com.kashiveda`  
**Firebase Project ID:** `kashiveda-87bf7`  
**React Native Version:** `0.87.1` (New Architecture Enabled)  
**React Version:** `19.2.3`  
**Android Compile SDK:** `37` | **Target SDK:** `36` | **Min SDK:** `24`  
**Gradle:** `9.4.1` | **Android Gradle Plugin (AGP):** `9.2.1` | **Kotlin:** `2.2.0`  

---

## 1. Preflight Verification Results

Before modifying any source files or build scripts, preflight integrity checks were executed:

1. **`android/app/google-services.json` Presence & Validation:**
   - **File Status:** Present at `C:\Projects\KashiVeda\android\app\google-services.json`.
   - **JSON Parsing:** Valid JSON structure.
   - **Project ID:** `kashiveda-87bf7`.
   - **Client Package Verification:** Confirmed client configuration matches `com.kashiveda` with legitimate OAuth and API key definitions.
   - **Secrets Protection:** No API keys, client secrets, or OAuth credentials were leaked into logs or source repositories.
2. **Android Application Identity:**
   - `android/app/build.gradle` confirms `namespace "com.kashiveda"` and `applicationId "com.kashiveda"`.
3. **Workspace Integrity:**
   - Existing user edits across `src/`, `supabase/`, and native assets were completely preserved.

---

## 2. Dependency Selection & Compatibility Evidence

### Installed Versions (Pinned Exactly)
- `@react-native-firebase/app`: **`21.14.0`**
- `@react-native-firebase/messaging`: **`21.14.0`**

### Compatibility Assessment & Selection Rationale
- **Version 27.x Assessment:** An inspection of npm registry listings (`@react-native-firebase/app@27.1.1`) revealed that version 27 introduced the Firebase JS SDK 13.x dependency tree, which demands Node.js `>=24.12.0` (triggering `EBADENGINE` warnings against Node `22.18.0`) and was engineered primarily for iOS Swift Package Manager migrations.
- **Version 21.14.0 Verification:** Version `21.14.0` was selected as the highest stable, fully compatible release:
  - Clean peer-dependency alignment with React `19.2.3` and React Native `0.87.1`.
  - Android SDK compatibility: `minSdk 21`, `targetSdk 34+`, `compileSdk 34+`.
  - Bundles Google Services Gradle plugin compatibility `4.4.2` and Firebase Android BOM `33.12.0`.
  - Zero `EBADENGINE` warnings on Node `22.18.0`.
  - Installed cleanly with standard npm resolution (zero `--force` or `--legacy-peer-deps` required).

---

## 3. Native Android Gradle Integration

Only the minimal required build files were modified:

### 1. `android/build.gradle`
Added the Google Services classpath inside `buildscript { dependencies { ... } }`:
```gradle
buildscript {
    dependencies {
        classpath("com.android.tools.build:gradle")
        classpath("com.facebook.react:react-native-gradle-plugin")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion")
        classpath("com.google.gms:google-services:4.4.2")
    }
}
```

### 2. `android/app/build.gradle`
Applied the Google Services plugin:
```gradle
apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"
apply plugin: "com.facebook.react"
apply plugin: "com.google.gms.google-services"
```

---

## 4. Android 13+ Runtime Permission Handling

### Manifest Declaration
Added to `android/app/src/main/AndroidManifest.xml`:
```xml
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
```

### Runtime Logic & Educational UX (`src/features/notifications/services/fcmService.ts`)
- **API Version Gating:** If `Platform.OS === 'android'` and `Platform.Version < 33`, notification permissions are granted automatically at installation; no redundant dialog is displayed.
- **Android 13+ (API 33+) Gating:** Uses `PermissionsAndroid.check()` to verify current status and `PermissionsAndroid.request()` only when triggered intentionally by the user.
- **State Handling:** Safely handles `granted`, `denied`, and `never_ask_again` without impeding app navigation or crashing when permission is denied.
- **Educational Flow:** Created `NotificationPermissionModal.tsx` to provide an educational prompt highlighting value (Puja updates, live video sessions, daily horoscope) before requesting system authorization.
- **Settings Screen Integration:** Integrated dynamic permission status and an "Enable" trigger directly into `NotificationPreferencesScreen.tsx`.

---

## 5. Notification Channels Implementation

Created in `MainApplication.kt` using native Android `NotificationManager` and `NotificationChannel` APIs during `onCreate()`. This guarantees all 4 channels exist before any remote notification arrives:

| Channel ID | Channel Name | Importance | Vibration | Description |
|---|---|:---:|:---:|---|
| `puja_updates` | Ritual & Booking Updates | **High** | Yes | Important updates regarding your puja rituals, bookings, and pandit assignments |
| `booking_reminders` | Booking Reminders | **Default** | Default | Upcoming reminders for scheduled pujas and live sessions |
| `astrology_insights` | Daily Vedic Astrology | **Default** | Default | Daily horoscope, planetary transits, and Vedic astrological guidance |
| `general_announcements` | General Announcements | **Default** | Default | Platform announcements, festival greetings, and updates |

Configured `puja_updates` as the default fallback channel in `AndroidManifest.xml`:
```xml
<meta-data
  android:name="com.google.firebase.messaging.default_notification_channel_id"
  android:value="puja_updates" />
```

---

## 6. Monochrome Notification Small Icon

### Created Asset: `android/app/src/main/res/drawable/ic_notification.xml`
- **Design:** Vector drawable of a Sacred Diya silhouette (radiant flame, lamp bowl, and base).
- **Color:** Pure white `#FFFFFFFF` on a fully transparent background.
- **Dimensions:** Android standard 24dp x 24dp viewport.
- **Status Bar Compliance:** Complies with Android status bar silhouette requirements (no multicolour assets, no white-box rendering issues).

### Associated Theme Asset: `android/app/src/main/res/values/colors.xml`
Defined KashiVeda Sacred Saffron brand tint:
```xml
<color name="notification_color">#E05A1B</color>
```

### Manifest Metadata Configuration
```xml
<meta-data
  android:name="com.google.firebase.messaging.default_notification_icon"
  android:resource="@drawable/ic_notification" />
<meta-data
  android:name="com.google.firebase.messaging.default_notification_color"
  android:resource="@color/notification_color" />
```

---

## 7. FCM Token Lifecycle & Diagnostic Testing

Implemented in `src/features/notifications/services/fcmService.ts` and `src/features/notifications/hooks/useFcm.ts`:
- **Token Retrieval:** Calls `messaging().getToken()` to obtain the device's FCM registration token.
- **Token Rotation:** Subscribes to `messaging().onTokenRefresh()` to capture updated registration tokens throughout the app's lifetime.
- **Dev-Only Diagnostic Tooling:**
  - In `__DEV__` mode, logs: `[FCM Diagnostic Token for Firebase Console]: <token>`.
  - In `NotificationPreferencesScreen.tsx`, renders a developer diagnostics card displaying the active FCM token with a one-tap **"Share / Copy FCM Token"** action (using React Native `Share` to copy to clipboard on Android).
  - In production builds (`__DEV__ === false`), the diagnostic card and console token printing are completely stripped.

---

## 8. Message Reception Lifecycle

### 1. Foreground Handling (`onMessage`)
- Subscribes via `fcmService.onForegroundMessage()`.
- Incoming messages are logged and forwarded to active UI listeners.
- **Duplicate Suppression:** Native tray notifications are suppressed while the application is in the foreground, allowing the existing Supabase Realtime subscription to manage in-app notification center badges without duplicate drawer clutter.

### 2. Background Handling (`setBackgroundMessageHandler`)
- Registered at the top-level entry point in `index.js` before `AppRegistry.registerComponent`.
- Notification-payload messages are handled natively by Android OS and rendered into the notification drawer with the designated channel and small icon.

### 3. Terminated State Handling (`getInitialNotification`)
- Evaluates `messaging().getInitialNotification()` to detect cold-start launches triggered by tapping an FCM notification.

---

## 9. Verification & Test Results

### 1. Targeted Unit Tests (`__tests__/fcm_native_integration.test.ts`)
```text
PASS __tests__/fcm_native_integration.test.ts
  Phase 7B: FCM Native Integration
    Android 13+ Permission Handling
      ✓ returns granted immediately on Android versions below 33
      ✓ checks POST_NOTIFICATIONS runtime permission on Android 33 and above
      ✓ requests runtime permission on Android 33+ and returns granted when user accepts
      ✓ handles denied permission without throwing
      ✓ handles permanently denied (never ask again) state
    FCM Token Lifecycle
      ✓ retrieves and caches the registration token on Android
      ✓ attaches token refresh listener and returns unsubscribe function
    Foreground & Background Handlers
      ✓ registers background message handler without throwing
      ✓ attaches foreground message listener and returns unsubscribe function
      ✓ retrieves initial notification for terminated state launch

Test Suites: 1 passed, 1 total
Tests:       10 passed, 10 total
```

### 2. Existing Notification Regression Tests (`src/features/notifications/__tests__/`)
```text
PASS src/features/notifications/__tests__/notification_localization.test.tsx
PASS src/features/notifications/__tests__/notification_phase1_money_types.test.tsx
PASS src/features/notifications/__tests__/notification_unknown_type.test.tsx
PASS src/features/notifications/__tests__/notifications.test.tsx
PASS src/features/notifications/__tests__/notification_phase2_pandit_types.test.tsx

Test Suites: 5 passed, 5 total
Tests:       72 passed, 72 total
```

---

## 10. Summary of Modified & Created Files

| File | Status | Description |
|---|:---:|---|
| `android/app/google-services.json` | **Verified** | Authoritative Firebase configuration (`com.kashiveda`) |
| `android/build.gradle` | **Modified** | Added Google Services Gradle classpath `4.4.2` |
| `android/app/build.gradle` | **Modified** | Applied `com.google.gms.google-services` plugin |
| `android/app/src/main/AndroidManifest.xml` | **Modified** | Added `POST_NOTIFICATIONS` and FCM default icon/color/channel metadata |
| `android/app/src/main/res/drawable/ic_notification.xml` | **Created** | Dedicated white silhouette vector small icon (Sacred Diya) |
| `android/app/src/main/res/values/colors.xml` | **Created** | Defined `@color/notification_color` (`#E05A1B`) |
| `android/app/src/main/java/com/kashiveda/MainApplication.kt` | **Modified** | Added native Android notification channel creation in `onCreate()` |
| `package.json` / `package-lock.json` | **Modified** | Installed and pinned `@react-native-firebase/app` and `messaging` `21.14.0` |
| `index.js` | **Modified** | Registered top-level FCM background message handler |
| `jest.setup.js` | **Modified** | Added Jest mocks for React Native Firebase modules |
| `src/features/notifications/services/fcmService.ts` | **Created** | Core FCM messaging service (tokens, permissions, handlers) |
| `src/features/notifications/services/index.ts` | **Modified** | Exported `fcmService` |
| `src/features/notifications/hooks/useFcm.ts` | **Created** | React hook for token lifecycle and permission management |
| `src/features/notifications/hooks/index.ts` | **Modified** | Exported `useFcm` |
| `src/features/notifications/components/NotificationPermissionModal.tsx` | **Created** | Pre-permission educational dialog |
| `src/features/notifications/screens/NotificationPreferencesScreen.tsx` | **Modified** | Added push notification status toggle and dev-only token sharing |
| `__tests__/fcm_native_integration.test.ts` | **Created** | 10 unit tests for Phase 7B native integration |

---

## 11. Instructions for Physical Android Device Testing

To send a test notification from the Firebase Console to your physical Android device:

1. **Launch the application on your Android device:**
   ```powershell
   npx react-native run-android
   ```
2. **Retrieve the device's FCM Token:**
   - In development mode, check your Metro console logs for:
     ```text
     [FCM Diagnostic Token for Firebase Console]: <YOUR_FCM_TOKEN>
     ```
   - Alternatively, navigate in the app to: **Profile > Notification Preferences**. Under the **Developer Diagnostics (FCM Testing)** section, tap **"Share / Copy FCM Token"**.
3. **Open Firebase Console:**
   - Go to [Firebase Console](https://console.firebase.google.com/) > Select **kashiveda-87bf7**.
   - Navigate to **Engage** > **Messaging** (or Cloud Messaging).
   - Click **Create your first campaign** > **Firebase Notification messages**.
   - Fill in:
     - **Notification title:** `KashiVeda Puja Update`
     - **Notification text:** `Your evening Ganga Aarti sankalp has been accepted.`
   - Click **Send test message**.
   - Paste your device's FCM token into the **Add an FCM registration token** field and click `+`.
   - Click **Test**.
4. **Observe Notification:**
   - **App in Background / Terminated:** A system notification card appears in the notification drawer with the Sacred Diya icon and saffron accent.
   - **Tapping the Notification:** Tapping the drawer card brings the app to the foreground.

---

## 12. Strict Scope Boundary Confirmation

- **iOS / APNs:** Untouched (zero Apple-specific files, no `GoogleService-Info.plist`, no Podfile edits).
- **Supabase Backend:** Untouched (zero database migrations, no `user_device_tokens` table, no Edge Function changes).
- **Notification Producers:** Existing Supabase Realtime in-app notification infrastructure remains completely intact.
- **Phase Boundary:** Phase 7B is complete. Phase 7C (Supabase Device Token Registry) has not been started.

