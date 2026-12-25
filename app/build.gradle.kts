plugins {
    id("com.android.application")
}

val prodServerUrl = "https://play.ludox.app"
val debugServerOverride = (project.findProperty("LUDOX_SERVER_URL") as String?)?.trim().orEmpty()

fun escapeBuildConfigString(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.ludotable.game"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ludotable.game"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "ONLINE_SERVER_URL", escapeBuildConfigString(prodServerUrl))
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            buildConfigField("String", "ONLINE_SERVER_URL", escapeBuildConfigString(prodServerUrl))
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

dependencies {
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.8.22"))
    implementation("androidx.appcompat:appcompat:1.7.1")

    // Authoritative Socket.IO client (native Java, keeps WebView setBlockNetworkLoads(true))
    implementation("io.socket:socket.io-client:2.1.2") {
        exclude(group = "org.json", module = "json")
    }
}
