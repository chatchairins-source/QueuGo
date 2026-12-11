# Signed Pilot Testing AAB (not certified)

The workflow is manual and Main-only. It uses the existing QueueGo Testing Firebase, backend and map services and builds the non-debuggable `pilotTesting` variant. It is not the certified Release variant, cannot publish to Google Play, does not replace the certified-release gate, and must not connect to Production. Do not add Production credentials. The `queuego-testing` GitHub Environment must remain protected and contain only Testing configuration and upload credentials.

The workflow preserves the nationwide PMTiles map archive and the separate Valhalla routing graph as install-time Rider assets. It verifies exact-source asset provenance and records compressed/uncompressed module sizes. Bundletool estimates are not Google Play delivery measurements. After a private Play testing upload, verify actual device-delivery sizes and per-pack limits, then install the Play-delivered Rider build and test first-launch offline map rendering and routing. Do not move these assets to fast-follow delivery without proving offline availability on first launch.

For each app, provide the highest Play versionCode, the next unused versionCode, the expected Play upload certificate SHA-256 for that app, and one versionName for the build. Version codes must be decimal, have no leading zero, and strictly exceed that app's Play maximum.

## Testing signing credentials

The workflow prefers app-specific credentials in the `queuego-testing` GitHub Environment:

- Customer: `QG_ANDROID_CUSTOMER_KEYSTORE_B64`, `QG_ANDROID_CUSTOMER_STORE_PASSWORD`, `QG_ANDROID_CUSTOMER_KEY_ALIAS`, `QG_ANDROID_CUSTOMER_KEY_PASSWORD`
- Merchant: `QG_ANDROID_MERCHANT_KEYSTORE_B64`, `QG_ANDROID_MERCHANT_STORE_PASSWORD`, `QG_ANDROID_MERCHANT_KEY_ALIAS`, `QG_ANDROID_MERCHANT_KEY_PASSWORD`
- Rider: `QG_ANDROID_RIDER_KEYSTORE_B64`, `QG_ANDROID_RIDER_STORE_PASSWORD`, `QG_ANDROID_RIDER_KEY_ALIAS`, `QG_ANDROID_RIDER_KEY_PASSWORD`

For backward compatibility with the existing Testing setup, each missing app-specific value may fall back to its corresponding legacy shared secret: `QG_ANDROID_KEYSTORE_B64`, `QG_ANDROID_STORE_PASSWORD`, `QG_ANDROID_KEY_ALIAS`, or `QG_ANDROID_KEY_PASSWORD`. This fallback does not bypass identity validation: every matrix job checks the selected key's SHA-256 against that app's separately supplied Play upload-certificate fingerprint. A shared key that does not match an app's expected fingerprint fails closed for that app. Configure all four app-specific values for any app whose upload key differs from the shared key. Never put secret values in source, workflow inputs, logs, PR comments or artifacts.

The workflow also requires the dedicated Testing Firebase configuration and Testing backend publishable key in `queuego-testing`. It validates the Firebase project identity and the three Android package clients without logging credential contents. Do not copy Production Firebase, backend, map or signing credentials into this environment.

## Acceptance boundary

A successful workflow produces signed, non-certified Testing candidates only. It does not certify the apps, deploy to Production, publish to a Play track, apply migrations, authorize live orders or perform financial settlement. A CI success is not physical-device acceptance. Retain each AAB with its SHA-256, signer fingerprint, applicationId, versionCode, exact source SHA and workflow provenance for QA review.

The historical run `48023340938` verified two install-time Play asset packs, but is not evidence that the current three signed Testing AABs have been built or accepted. Its artifact archive size is not an individual AAB size or device download size.
