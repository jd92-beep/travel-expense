# Compact Android release inputs

The release uses the **indexed Compact web client**, not the old web client from
the native shell. `scripts/stage-android.py` exports an allowlist from the index
into a fresh temporary directory. It gets the Android template and Capacitor
configuration from the pinned Git object
`2fad581130b219727311ddece253cdb786a560f4` and applies the insets and native
bridge patches. This requires that commit to be available locally, not a shallow
checkout missing the shell. No untracked files, local env files, old bundles,
test fixtures, or signing files are copied from the project into the web source.

1. Use a reviewed index, installed dependencies matching this client's lockfile,
   and a separate installation of the Capacitor packages from the pinned shell's
   lockfile. Set `NATIVE_MODULES` to that installation's absolute `node_modules`
   directory. The script checks the native package versions and uses no network.
2. From the repository root, capture the printed staging path:
   `STAGE="$(python3 app-compact/scripts/stage-android.py "$NATIVE_MODULES")"`.
   A missing patch context or mismatched package / visible version stops staging.
   Keep the source version in sync with the lockfile; the Android version code
   is `major * 10000 + minor * 100 + patch`.
3. In the staging path, run `npm run typecheck`, `npm run build:root` and
   `"$NATIVE_MODULES/.bin/cap" sync android`. Use a clean environment with only
   the verified public Supabase URL and publishable key and the Compact public
   origin for web configuration. Never copy an env file or place provider
   or service credentials in the build. Confirm App Links and the Android
   authentication callback match the intended origin and signing certificate.
4. From the staged `android/`, use JDK 21, Android SDK 36 and the approved
   offline Gradle cache. For release, point `TRAVEL_RELEASE_PROPS` to the
   existing protected external properties file; the keystore path is relative
   to that file. Run `./gradlew --offline assembleRelease`. Never publish an
   unsigned, debug, or fixture build.
5. Verify the APK signature against the release fingerprint, application ID,
   version, manifest permissions, absence of debug flags and backup, native
   plugin list and bundled web bytes. Scan source, bundled assets and archive
   entries. Test upgrade from the prior signed APK, startup and navigation.
   A successful local build does not prove that external OAuth, hardware
   camera or production sync work.

The Android bridge implements PKCE callback handling, camera and image input,
file export / sharing, and Android back navigation. Keep these paths in sync
when changing the corresponding web components. Unmodified web builds do not
load Capacitor or require the Android SDK.
