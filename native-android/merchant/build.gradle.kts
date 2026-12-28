plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}
android {
    namespace = "com.queuego.merchant"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.queuego.merchant"
        minSdk = 26
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionCode = providers.environmentVariable("QG_MERCHANT_VERSION_CODE").orNull?.toInt() ?: 3
        versionName = providers.environmentVariable("QG_NATIVE_VERSION_NAME").orNull ?: "0.3.0-visual-blueprint"
        manifestPlaceholders["queuegoMapServiceBaseUrl"] =
            providers.environmentVariable("QG_MAP_SERVICE_BASE_URL").orNull
                ?.takeIf { it.isNotBlank() } ?: "https://queuego-map-buriram.onrender.com"
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.0.0"))
    implementation("com.google.firebase:firebase-messaging")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation(project(":shared"))
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.compose.material3:material3:1.4.0")
    implementation("androidx.compose.ui:ui:1.11.4")
    implementation("androidx.compose.foundation:foundation:1.11.4")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.google.zxing:core:3.5.3")
}

// Package the exact Web Delivery renderer; never maintain a second receipt layout.
val deliveryPrintAssets = layout.buildDirectory.dir("generated/delivery-print-assets")
val prepareDeliveryPrintAssets by tasks.registering(Copy::class) {
    from(rootProject.file("../merchant/delivery-ticket.js"))
    into(deliveryPrintAssets)
}
android.sourceSets.getByName("main").assets.srcDir(deliveryPrintAssets.get().asFile)
tasks.named("preBuild").configure { dependsOn(prepareDeliveryPrintAssets) }
