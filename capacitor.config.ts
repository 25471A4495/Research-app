/**
 * NAROKA MIND — Capacitor Multi-Platform Configuration (Android & iOS)
 *
 * Prerequisites to generate native builds (run locally with SDKs installed):
 *   npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios
 *   VITE_API_BASE_URL=https://YOUR_PRODUCTION_DOMAIN/api npm run build
 *   npx cap add android && npx cap add ios
 *   npx cap sync
 *
 * Android requires Android Studio + Java 17 + keystore signing config.
 * iOS requires macOS + Xcode + Apple Developer Account + provisioning profile.
 */
const config = {
  appId: 'com.narokamind.app',
  appName: 'NAROKA MIND',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: '#141414',
      showSpinner: false,
    },
    StatusBar: {
      backgroundColor: '#141414',
      style: 'DARK',
    },
  },
};

export default config;
