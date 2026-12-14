plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "dev.ledon.browser"
    // OkHttp 5.5 and androidx.core 1.19 require compiling against API 37; the app still targets 36.
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.ledon.browser"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            // Ledon is sideloaded: sign release builds with the debug key so assembleRelease
            // produces an installable APK without a private keystore.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        // Kotlin's jvmTarget follows targetCompatibility with built-in Kotlin.
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
        viewBinding = true
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.activity.ktx)
    implementation(libs.material)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.service)
    implementation(libs.androidx.preference.ktx)
    implementation(libs.androidx.recyclerview)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)

    testImplementation(libs.junit)
    // Android's org.json is a stub on the JVM; use the reference implementation in unit tests.
    testImplementation(libs.org.json)
}
