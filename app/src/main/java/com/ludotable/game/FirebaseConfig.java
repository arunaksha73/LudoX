package com.ludotable.game;

/**
 * Isolated Firebase configuration for Online Multiplayer.
 *
 * Replace the four placeholder strings below with the values from your Firebase project:
 *   Firebase Console -> Project settings -> Your apps -> Android app (or google-services.json)
 *   - API_KEY        : client[].api_key[].current_key
 *   - APPLICATION_ID : client[].client_info.mobilesdk_app_id
 *   - PROJECT_ID     : project_info.project_id
 *   - DATABASE_URL   : project_info.firebase_url  (e.g. "https://<project-id>-default-rtdb.firebaseio.com")
 *
 * Offline modes (Solo AI and Pass & Play) never require Firebase and work even when
 * these placeholders are not filled in yet.
 */
public final class FirebaseConfig {

    public static final String API_KEY = "YOUR_FIREBASE_API_KEY";
    public static final String APPLICATION_ID = "YOUR_FIREBASE_APP_ID";
    public static final String PROJECT_ID = "YOUR_FIREBASE_PROJECT_ID";
    public static final String DATABASE_URL = "https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com";

    private FirebaseConfig() {}

    public static boolean isConfigured() {
        return !isPlaceholder(API_KEY)
            && !isPlaceholder(APPLICATION_ID)
            && !isPlaceholder(PROJECT_ID)
            && !isPlaceholder(DATABASE_URL)
            && DATABASE_URL.startsWith("https://");
    }

    private static boolean isPlaceholder(String value) {
        return value == null
            || value.trim().isEmpty()
            || value.contains("YOUR_");
    }
}
