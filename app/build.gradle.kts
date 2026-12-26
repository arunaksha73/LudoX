import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val prodServerUrl = "https://ludox-server-5ey5.onrender.com"
val debugServerOverride = (project.findProperty("LUDOX_SERVER_URL") as String?)?.trim().orEmpty()

fun escapeBuildConfigString(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

// Load release signing credentials from untracked keystore.properties or environment variables.
val keystoreProps = Properties()
val keystorePropsFile = rootProject.file("keystore.properties")
if (keystorePropsFile.isFile) {
    keystorePropsFile.inputStream().use { keystoreProps.load(it) }
}

fun signingProp(propKey: String, envKey: String): String? =
    keystoreProps.getProperty(propKey)?.trim()?.takeIf { it.isNotEmpty() }
        ?: System.getenv(envKey)?.trim()?.takeIf { it.isNotEmpty() }

val releaseStoreFilePath = signingProp("storeFile", "LUDOX_STORE_FILE")
val releaseStorePassword = signingProp("storePassword", "LUDOX_STORE_PASSWORD")
val releaseKeyAlias = signingProp("keyAlias", "LUDOX_KEY_ALIAS")
val releaseKeyPassword = signingProp("keyPassword", "LUDOX_KEY_PASSWORD")
val hasReleaseSigning =
    releaseStoreFilePath != null &&
        releaseStorePassword != null &&
        releaseKeyAlias != null &&
        releaseKeyPassword != null

android {
    namespace = "com.ludotable.game"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ludotable.game"
        minSdk = 24
        targetSdk = 36
        versionCode = 202
        versionName = "2.1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "ONLINE_SERVER_URL", escapeBuildConfigString(prodServerUrl))
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                val resolvedStore = file(releaseStoreFilePath!!)
                if (!resolvedStore.isFile) {
                    throw GradleException("Release keystore not found: ${resolvedStore.absolutePath}")
                }
                storeFile = resolvedStore
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            buildConfigField("String", "ONLINE_SERVER_URL", escapeBuildConfigString(prodServerUrl))
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isDebuggable = true
            val resolvedDebugUrl = if (debugServerOverride.isNotEmpty()) debugServerOverride else prodServerUrl
            buildConfigField("String", "ONLINE_SERVER_URL", escapeBuildConfigString(resolvedDebugUrl))
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:2.1.21"))
    implementation("androidx.appcompat:appcompat:1.7.1")

    // Authoritative Socket.IO client (native Java, keeps WebView setBlockNetworkLoads(true))
    implementation("io.socket:socket.io-client:2.1.2") {
        exclude(group = "org.json", module = "json")
    }

    // Native LiveKit Cloud voice chat SDK (keeps WebView setBlockNetworkLoads(true))
    implementation("io.livekit:livekit-android:2.32.0")
}
