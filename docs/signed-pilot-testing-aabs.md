# Signed Pilot Testing AAB (not certified)

The workflow is manual and Main-only. It uses the existing QueueGo-Testing Firebase, backend and map service, and explicitly enables the non-debuggable `pilotTesting` build type initialized from release. It is not the certified Release variant, cannot publish to Play, and cannot substitute for the certified release gate. The ordinary release configuration and its existing gate are unchanged. Do not add Production credentials.

## Required Play metadata

For each app, provide:
- The highest versionCode currently present in Play Console.
- A new, unused versionCode greater than that maximum.
- The expected Play upload certificate SHA-256 for that specific app.
- One versionName for this build.

The workflow rejects missing, malformed or non-increasing version codes and rejects a certificate fingerprint that does not match the selected app's upload key.

## Required Testing signing secrets

Configure all four app-specific signing secrets in the GitHub `queuego-testing` Environment for **each** application. There is no shared-secret fallback.

| App | Required secret names |
|---|---|
| Customer | `QG_ANDROID_CUSTOMER_KEYSTORE_B64`, `QG_ANDROID_CUSTOMER_STORE_PASSWORD`, `QG_ANDROID_CUSTOMER_KEY_ALIAS`, `QG_ANDROID_CUSTOMER_KEY_PASSWORD` |
| Merchant | `QG_ANDROID_MERCHANT_KEYSTORE_B64`, `QG_ANDROID_MERCHANT_STORE_PASSWORD`, `QG_ANDROID_MERCHANT_KEY_ALIAS`, `QG_ANDROID_MERCHANT_KEY_PASSWORD` |
| Rider | `QG_ANDROID_RIDER_KEYSTORE_B64`, `QG_ANDROID_RIDER_STORE_PASSWORD`, `QG_ANDROID_RIDER_KEY_ALIAS`, `QG_ANDROID_RIDER_KEY_PASSWORD` |

All 12 secrets are required across the three apps. Each matrix job reads only the four secrets for its own role. If any required secret is missing, the job fails closed; it does not fall back to a shared key or another app's credentials. Never put secret values in source, PR comments, logs or workflow inputs.

The workflow also requires the Testing Firebase configuration and dedicated Testing backend publishable key in `queuego-testing`. It validates the Firebase project and the three Android package clients without logging credential contents.

## Rider offline assets and size evidence

The workflow restores the exact-source Rider offline candidate and verifies its provenance before packaging the two install-time asset packs. Preserve both the nationwide PMTiles map archive and the separate Valhalla routing graph. Do not replace install-time delivery with fast-follow delivery without proving first-launch offline availability.

Bundletool records module sizes and synthetic device-targeted download estimates. These estimates are not Play Console delivery measurements and are not physical-device acceptance. After uploading to a private Play testing track, verify actual compressed device delivery sizes and per-pack limits, then install the Play-delivered Rider build and test offline routing.

## Acceptance boundary

The workflow creates signed, non-debuggable **Testing candidates only**. It does not certify the app, deploy to Production, publish to a Play track, perform migrations or authorize live orders. A successful CI run is not device acceptance. Retain the AAB, SHA-256 manifest, signer fingerprint, exact source SHA and workflow provenance for QA review.

The historical run `48023340938` verified two install-time Play asset packs, but is not evidence that the current three signed AABs have been built or accepted. Its artifact archive size is not an individual AAB or device download size.
