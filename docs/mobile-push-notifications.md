# Mobile Push Notifications

This document describes the recommended production push-notification setup for the MetaCells mobile app.

The goal is to deliver real system notifications on:

- Android
- iOS

for events such as:

- new action requests that need approval
- formula-driven passive notifications such as `=NOTIFICATION(message, media)`
- optional job-completion notifications later

The existing websocket channel should stay in place as an additional fallback path while the app is already open.

## Recommendation

Use:

- `Firebase Cloud Messaging (FCM)` as the single push provider for Android and iOS delivery
- the existing `app/` runtime as the trusted backend that stores device tokens and sends push messages
- the existing websocket stream as a secondary in-app fallback channel

Do not add a separate push server unless you later need independent scaling, tenant-isolated credentials, or a dedicated notification pipeline.

## Why This Shape

This repo already has the right place for trusted server-side work:

- `app/server.js`
- `app/imports/api/auth/*`
- `app/imports/api/actions/*`

That means push can live inside the existing runtime:

- mobile app registers a device token with `app/`
- `app/` stores the token
- `app/` sends an FCM message when a new approval request or passive notification request is created

No extra public service is required for the first production rollout.

## Platform Model

### Android

Android devices receive push directly through FCM.

### iOS

iOS still requires Apple Push Notification service (`APNs`), but FCM can be used as the sending layer.

That means:

- the app still integrates Firebase Messaging
- Apple push capabilities still need to be enabled
- an APNs auth key still needs to be created in the Apple Developer account
- that APNs key is uploaded to Firebase so Firebase can deliver to iOS devices

## External Accounts And Console Setup

### 1. Firebase project

Create one Firebase project for the mobile app.

Inside that project:

- add the Android app with package id `com.metacells.app`
- add the iOS app with the iOS bundle id used by the generated Xcode project

Artifacts you will need:

- Android `google-services.json`
- iOS `GoogleService-Info.plist`
- server-side Firebase service account credentials

### 2. Apple Developer setup

For iOS push you need:

- Apple Developer account
- Push Notifications capability enabled for the iOS app target
- an APNs auth key (`.p8`)

Upload the APNs auth key to Firebase for the iOS app.

### 3. Android notification permission

For Android 13 and later, the app must request the runtime notification permission:

- `POST_NOTIFICATIONS`

Without that, push may arrive but not be shown to the user.

## What Must Be Added To `app/`

### 1. Device token storage

Add a persistence layer for mobile push devices.

Recommended fields:

- `userId`
- `platform` (`android` or `ios`)
- `fcmToken`
- `appVersion`
- `deviceLabel`
- `lastSeenAt`
- `disabledAt`
- `createdAt`
- `updatedAt`

Behavior:

- one user can have multiple active devices
- the same device token can be refreshed and updated over time
- invalid tokens should be disabled, not silently kept forever

### 2. Authenticated registration endpoint

Add an authenticated API route in `app/`:

- `POST /api/mobile/push/register`

Expected payload:

```json
{
  "platform": "android",
  "token": "<fcm-registration-token>",
  "appVersion": "0.1.0",
  "deviceLabel": "Pixel 9 Pro"
}
```

This route should:

- require existing mobile auth
- resolve the current user from the bearer token
- upsert the device token row
- update `lastSeenAt`

Also add:

- `POST /api/mobile/push/unregister`

This route should disable the current token when:

- the user signs out
- the app wants to explicitly remove a stale registration

### 3. FCM sender module

Add a dedicated server-side module for Firebase Admin initialization and sending.

Suggested location:

- `app/imports/api/push/index.js`

Responsibilities:

- initialize Firebase Admin once
- load credentials from env
- send messages to one or many device tokens
- normalize failures
- mark invalid tokens as disabled

Recommended env variables:

- `METACELLS_FIREBASE_PROJECT_ID`
- `METACELLS_FIREBASE_CLIENT_EMAIL`
- `METACELLS_FIREBASE_PRIVATE_KEY`

Optional:

- `METACELLS_PUSH_ANDROID_CHANNEL_ID`
- `METACELLS_PUSH_ANDROID_CHANNEL_NAME`

Keep credentials only in `app/.env` or production secret storage. Never ship them to the mobile app.

### 4. Action-request trigger integration

Integrate push sending where new approval requests or notification requests are created.

Current approval logic already lives in:

- `app/imports/api/actions/index.js`

The push trigger should happen when:

- a new pending approval request becomes visible to a mobile user
- a new `NOTIFICATION()` request is created for the workbook owner

Message payload should include enough data for deep-link navigation:

```json
{
  "type": "notification",
  "requestId": "<request-id>",
  "title": "Workbook notification",
  "body": "Build finished successfully",
  "screen": "approvals"
}
```

Do not embed sensitive workbook content that should not appear on the lock screen.

`NOTIFICATION()` design decisions:

- formula shape: `=NOTIFICATION(message, media)`
- target: workbook owner by default
- dedupe: only emit a new push when the effective formula inputs actually change
- desktop surface: archive/history entry, not a long-lived pending approval
- lifecycle: auto-archive after push handoff instead of waiting for `Confirm` / `Cancel`

### 5. Delivery hygiene

The sender must handle:

- invalid registration tokens
- unregistered devices
- expired tokens

When FCM says the token is invalid or unregistered:

- mark the token row as disabled
- stop sending to it

## What Must Be Added To `mobile/metacells-mobile-app`

### 1. Firebase Messaging client integration

The mobile app currently uses a Tauri mobile shell. Real push requires native mobile integration in the generated Android and iOS projects.

That means:

- Android: add Firebase Messaging SDK to the generated Android project
- iOS: add Firebase Messaging SDK to the generated Xcode project

You should treat this as native mobile setup work, not just webview JavaScript work.

### 2. Permission flow

The app must request notification permission explicitly.

### Android

- declare `POST_NOTIFICATIONS`
- request runtime permission on Android 13+

### iOS

- request notification authorization from the user
- register for remote notifications

The app should do this after sign-in, not on first cold launch before the user understands why.

### 3. Token capture and backend registration

Once the device receives an FCM registration token:

- send it to `POST /api/mobile/push/register`
- include the authenticated bearer token already used by the mobile app

Also handle token refresh:

- when Firebase rotates the token, send the new token to the same endpoint

### 4. Push tap behavior

When a notification is tapped, the mobile app should open:

- the approvals screen
- optionally the specific request if `requestId` is included

For `NOTIFICATION()` this should open the same inbox/history surface used for archived action requests, so the push target has a stable place to inspect what was sent.

That requires:

- parsing push payload data in the native layer
- passing the target payload into the Tauri app
- restoring the intended screen on launch or resume

### 5. Sign-out behavior

When the user signs out:

- unregister the current device token from `app/`
- clear any cached push-navigation state

## Suggested Repo Changes

### `app/`

Suggested additions:

- `app/imports/api/push/index.js`
- `app/imports/api/push/storage.js`
- `app/imports/api/push/routes.js`

Suggested integration points:

- register routes from `app/server.js`
- trigger sends from `app/imports/api/actions/index.js`

### `mobile/metacells-mobile-app`

Suggested additions:

- frontend command or native bridge to request notification permission
- native Android Firebase Messaging integration in `src-tauri/gen/android`
- native iOS Firebase Messaging integration in `src-tauri/gen/apple`
- device-token registration call in `src/App.jsx` after sign-in succeeds

## Rollout Plan

### Phase 1: server contract and storage

Implement in `app/`:

- token storage
- register/unregister endpoints
- Firebase Admin sender
- manual test endpoint for sending a push to one token

Exit criteria:

- backend can send a push to a known FCM token

### Phase 2: Android end to end

Implement:

- Android Firebase setup
- Android permission request
- token registration to `app/`
- notification tap routing

Exit criteria:

- Android device receives a real push while the app is backgrounded
- tapping the notification opens MetaCells to approvals

### Phase 3: iOS end to end

Implement:

- Apple Push capability
- APNs auth key upload to Firebase
- iOS Firebase setup
- token registration to `app/`
- notification tap routing

Exit criteria:

- physical iPhone receives a real push while the app is backgrounded
- tapping the notification opens MetaCells to approvals

Note: iOS push must be tested on a physical device. Simulator coverage is not enough for production push validation.

### Phase 4: operational hardening

Add:

- retry rules
- token cleanup
- minimal delivery logs
- rate limiting if approvals can fan out heavily
- dedupe validation for `NOTIFICATION()` so unchanged recomputes do not create new push sends

Recommended server-side logging fields:

- `userId`
- `requestId`
- `platform`
- `pushType`
- `attemptedDeviceCount`
- `successfulDeviceCount`
- `failedDeviceCount`

## Minimal Production Checklist

- Firebase project created
- Android app added in Firebase
- iOS app added in Firebase
- APNs auth key created and uploaded to Firebase
- Firebase service account configured in `app/`
- `POST /api/mobile/push/register` implemented
- device token storage implemented
- approval-trigger push send implemented
- Android permission flow implemented
- iOS permission flow implemented
- push tap opens approvals
- invalid tokens are disabled automatically

## What Is Not Required

You do not need:

- a separate push microservice
- direct APNs server code in `app/`
- separate Android and iOS sending backends

For this repo, the simplest production architecture is:

- mobile app integrates Firebase Messaging
- `app/` stores device tokens
- `app/` sends through Firebase
- Firebase delivers to Android directly and to iOS via APNs

## Official References

- Firebase Cloud Messaging overview:
  - https://firebase.google.com/docs/cloud-messaging
- FCM server-side sending:
  - https://firebase.google.com/docs/cloud-messaging/send-message
- FCM Android client setup:
  - https://firebase.google.com/docs/cloud-messaging/android/client
- FCM Apple client setup:
  - https://firebase.google.com/docs/cloud-messaging/ios/client
- Add Firebase to Apple apps:
  - https://firebase.google.com/docs/ios/setup
- Android notification permission:
  - https://developer.android.com/guide/topics/ui/notifiers/notification-permission
- Apple APNs auth key setup:
  - https://developer.apple.com/help/account/capabilities/communicate-with-apns-using-authentication-tokens/
