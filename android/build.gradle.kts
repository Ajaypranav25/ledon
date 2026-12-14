// Top-level build file.
buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        // AGP 9 compiles Kotlin itself ("built-in Kotlin"); this pins the Kotlin Gradle plugin it uses
        // (AGP 9.5 would otherwise default to KGP 2.2.10).
        classpath(libs.kotlin.gradle.plugin)
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
}
