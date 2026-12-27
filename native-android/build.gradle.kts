import com.android.build.api.dsl.ApplicationExtension

plugins {
    id("com.android.application") version "9.4.0" apply false
    id("com.android.library") version "9.4.0" apply false
    id("com.android.asset-pack") version "9.4.0" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.10" apply false
    id("com.google.gms.google-services") version "4.5.0" apply false
}

// One source identity and timestamp for Customer/Merchant/Rider from this build.
// PR events may expose a synthetic merge SHA even when checkout pins the branch HEAD.
// Embed the source actually compiled, never the surrounding workflow event identity.
val nativeSourceSha = providers.exec { workingDir(rootDir); commandLine("git", "rev-parse", "HEAD") }
        .standardOutput.asText.get().trim()
require(nativeSourceSha.matches(Regex("[0-9a-fA-F]{40}"))) { "An exact Git SHA is required" }
val nativeBuiltUtc = java.time.Instant.now().toString()

// One signing implementation for all three Native apps. Credentials stay in
// runner/local environment and are never given a debug-key fallback.
val releaseKeystore = providers.environmentVariable("QG_ANDROID_KEYSTORE_PATH").orNull
val releaseStorePassword = providers.environmentVariable("QG_ANDROID_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("QG_ANDROID_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("QG_ANDROID_KEY_PASSWORD").orNull
val signingAvailable = listOf(releaseKeystore, releaseStorePassword, releaseKeyAlias, releaseKeyPassword)
    .all { !it.isNullOrBlank() }

val pilotTestingRelease = providers.environmentVariable("QG_PILOT_TESTING_RELEASE").orNull == "1"
if (pilotTestingRelease) {
    require(signingAvailable) { "Pilot Testing release requires explicit upload-key signing" }
    require(providers.environmentVariable("QG_DEBUG_BACKEND_URL").orNull ==
        "https://ddauuodnxnclabevwmgu.supabase.co") { "Pilot Testing must use the dedicated Testing backend" }
    require(providers.environmentVariable("QG_MAP_SERVICE_BASE_URL").orNull ==
        "https://queuego-map-testing.onrender.com") { "Pilot Testing must use the dedicated Testing map" }
    require(providers.environmentVariable("QG_NATIVE_VERSION_NAME").orNull?.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+")) == true) {
        "Pilot Testing requires an explicit versionName"
    }
    for (role in listOf("CUSTOMER", "MERCHANT", "RIDER")) {
        val code = providers.environmentVariable("QG_${role}_VERSION_CODE").orNull?.toIntOrNull()
        val max = providers.environmentVariable("QG_${role}_PLAY_MAX_VERSION_CODE").orNull?.toIntOrNull()
        require(code != null && max != null && max >= 0 && code in 1..2100000000 && code > max) {
            "Pilot Testing requires a fresh Play versionCode for $role"
        }
    }
}

val verifyNativeReleaseGate = tasks.register<Exec>("verifyNativeReleaseGate") {
    workingDir(rootProject.projectDir.parentFile)
    // Artifact creation is separate from device acceptance and public launch.
    // The owner tests after Play installation; never manufacture certification.
    val gate = if (providers.environmentVariable("QG_PRODUCTION_FILES_ONLY").orNull == "1")
        "qa/verify-production-build-inputs.py" else "qa/verify-native-release-gate.py"
    commandLine("python3", rootProject.file(gate).absolutePath)
}

subprojects {
    // Only the explicitly prepared Rider QA/release build selects the audited
    // source-built component. Existing Customer/Merchant builds keep their SDK.
    if (providers.environmentVariable("QG_MAPLIBRE_COMPAT_REPOSITORY").isPresent) {
        configurations.configureEach {
            resolutionStrategy.eachDependency {
                if (requested.group == "org.maplibre.gl" && requested.name == "android-sdk-opengl") {
                    require(requested.version == "13.7.1") { "Review MapLibre compatibility patch before changing SDK version" }
                    useVersion("13.7.1-qg4625.1")
                }
            }
        }
    }
    pluginManager.withPlugin("com.android.application") {
        extensions.configure<ApplicationExtension> {
            // PMTiles uses random byte-range reads from the APK. Compressing a
            // nationwide archive would require inflating it to serve tile reads.
            androidResources.noCompress += "pmtiles"
            androidResources.ignoreAssetsPatterns += ".*"
            buildFeatures.buildConfig = true
            defaultConfig {
                buildConfigField("String", "GIT_SHA", "\"$nativeSourceSha\"")
                buildConfigField("String", "BUILT_UTC", "\"$nativeBuiltUtc\"")
            }
            val nativeReleaseSigning = if (signingAvailable) signingConfigs.create("queuegoRelease") {
                storeFile = file(releaseKeystore!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            } else null
            buildTypes.getByName("release") {
                isDebuggable = false
                signingConfig = nativeReleaseSigning
            }
            // An explicitly enabled, non-debuggable, upload-key-signed testing variant.
            // Certified release remains unchanged and keeps its original gate.
            if (pilotTestingRelease) {
                buildTypes.create("pilotTesting") {
                    initWith(buildTypes.getByName("release"))
                    matchingFallbacks += listOf("release")
                    isDebuggable = false
                    signingConfig = requireNotNull(nativeReleaseSigning)
                }
            }
        }
        tasks.configureEach {
            // Guard direct internal release tasks too, not just assemble/bundle entry points.
            if (name.contains("Release")) {
                dependsOn(verifyNativeReleaseGate)
            }
        }
    }
}

