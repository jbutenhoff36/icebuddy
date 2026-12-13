# IceBuddy on Google Play and the App Store

The Android and iPhone apps are the website's own code inside a thin native shell
([Capacitor](https://capacitorjs.com)). There is one codebase. Every change to `src/`, `index.html` or `public/`
goes to the website and to both apps.

| Folder | What it is |
|---|---|
| `src/`, `index.html`, `public/` | The app itself, for the website and both store apps |
| `src/native.js` | The few things the store apps do differently (live updates, native push, native GPS) |
| `android/` | The Android Studio project |
| `ios/` | The Xcode project |
| `capacitor.config.json` | App ID `com.northernlogic.icebuddy`, name, plugin settings |
| `assets/` | Source pictures for the app icon and launch screen (`node scripts/make-app-icons.mjs` redraws them) |

## How changes reach people

| You change | Website | Store apps |
|---|---|---|
| Screens, maps, wording, report rules, fixes (anything in `src/`, `index.html`, `public/`) | Live a few minutes after merging to `main` (Render) | **Automatically**, no store review. The app downloads the changed files in the background and switches to them the next time it's closed or put in the background. |
| Lake data (`public/data/`) | Same | Same (about 15 MB when the lake file changes) |
| Database, Supabase functions | Live when applied | Live when applied |
| A new native plugin, permission, app icon, app name, or the native projects in `android/` or `ios/` | Not affected | **Needs a new store release** (upload a new build; Apple review takes about a day) |

How the automatic part works: `npm run build` writes `dist/app-update.json`, a list of every file with its
fingerprint. Each time the app opens, it reads that list from https://icebuddy.onrender.com/, downloads only
files whose fingerprint changed, and keeps the old version until the new one is fully downloaded. If a new
version fails to start, the app rolls back to the last good one by itself. This is
[Capacitor Updater](https://github.com/Cap-go/capacitor-updater) (free, open source, MPL-2.0) with no Capgo
cloud account; its usage statistics are turned off.

Both stores allow this. Apple's rule 2.5.2 and Google's policy permit updating JavaScript, HTML and CSS that
runs in the app's web view, as long as an update doesn't change what the app is for.

**When web code needs a newer native shell** (for example after adding a new Capacitor plugin), raise
`icebuddyApp.minNativeBuild` in `package.json` to the new build number. Older installs then keep their current
version until the store update reaches them, instead of loading code they can't run.

## What John needs to do

Most of this is one-time setup. Nothing here costs anything except the two store fees.

1. **D-U-N-S number for Northern Logic LLC.** Free from Dun & Bradstreet. Apple's lookup tool is the fastest
   route: https://developer.apple.com/enroll/duns-lookup/ (it can take up to about 5 business days).
2. **A website on Northern Logic's own domain.** Apple requires a public, working website on the
   organization's domain to enroll an organization (not a social page or a parked domain). A simple page at
   something like `northernlogic.app` listing IceBuddy is enough. `icebuddy.onrender.com` doesn't count because
   it isn't Northern Logic's domain.
3. **Apple Developer Program, as an organization** ($99 a year): https://developer.apple.com/programs/enroll/
   Enroll as Northern Logic LLC with the D-U-N-S number.
4. **Google Play Console, as an organization** ($25 once): https://play.google.com/console/signup
   Choose "an organization", use the same D-U-N-S number. Organization accounts don't have the rule that new
   personal accounts must run a 14-day closed test with 12 testers before going public.
5. **A Mac with Xcode** to build and upload the iPhone app (any Mac from the last few years, Xcode is free).
   No Mac: GitHub's macOS runners can build and upload it instead; ask Claude to set that up once the Apple
   account exists.
6. **Firebase project** (free) for Android notifications: https://console.firebase.google.com
   - Add an Android app with package name `com.northernlogic.icebuddy`, download `google-services.json`
     and put it in `android/app/`.
   - Project settings > Service accounts > "Generate new private key". Keep that JSON private.
7. **Apple push key**: in the Apple developer site, Certificates, Identifiers & Profiles > Keys > "+", tick
   "Apple Push Notifications service (APNs)", download the `.p8` file (it can only be downloaded once). Note the
   Key ID and your Team ID.
8. **Supabase Edge Function secrets** (Dashboard > Edge Functions > Secrets), then redeploy the
   `notify-alerts` and `account` functions:
   - `FCM_SERVICE_ACCOUNT`: the whole Firebase service-account JSON from step 6
   - `APNS_KEY`: the text of the `.p8` file from step 7
   - `APNS_KEY_ID`, `APNS_TEAM_ID`
   - `APNS_TOPIC`: `com.northernlogic.icebuddy`

   Until these are set, the functions skip app phones and keep sending web notifications as before.
9. **Store listings**: short and long description, a privacy policy link
   (https://icebuddy.onrender.com/privacy.html), a support email, the age rating questionnaires, the data-safety
   form (Google) and privacy "nutrition label" (Apple), and screenshots. The app is set to iPhone only, so Apple
   needs only iPhone screenshots (6.9-inch). Google needs at least 2 phone screenshots and a 1024×500 feature
   graphic. Claude can draft the text and make the screenshots.
10. **Apple review notes**: give the reviewer a test sign-in. Reviewers can't read your email, so create a
    review account the email-code sign-in will accept, or ask Claude to add a review-only sign-in path.

## Building a release

Every release needs a higher build number than the last one:
`versionCode` in `android/app/build.gradle`, and "Build" (`CURRENT_PROJECT_VERSION`) in Xcode. If that release
added a native plugin, also raise `icebuddyApp.minNativeBuild` in `package.json` to that number.

Commands use Node 24 or newer (Capacitor's command line requires it).

**Android** (Android Studio):
```
npm ci
npm run app:android        # builds the web app, copies it in, opens Android Studio
```
Then Build > Generate Signed App Bundle > Android App Bundle, create an upload key the first time (keep the
`.jks` file and its password somewhere safe and never commit it), and upload the `.aab` in Play Console.
Turn on Play App Signing when asked.

**iPhone** (Xcode on a Mac):
```
npm ci
npm run app:ios            # builds the web app, copies it in, opens Xcode
```
In Xcode: select the App target > Signing & Capabilities, pick the Northern Logic team, check that "Push
Notifications" is listed (the project already has the entitlement). Then Product > Archive > Distribute App >
App Store Connect. The build shows up in TestFlight for testing, and you submit it for review from App Store
Connect.

Every pull request that touches the app shells also builds both apps on GitHub (the "Apps" check). The Android
run attaches a test APK you can install on an Android phone.

## What makes the apps more than a website (Apple guideline 4.2)

Apple rejects apps that are only a website in a frame. The IceBuddy apps add:
- **Native push notifications** for "Notify me" alerts (Firebase on Android, Apple Push on iPhone). On the
  website, iPhone users only get alerts after adding IceBuddy to their Home Screen; in the app they just work.
- **Native GPS** for placing a report and recording trails, with one system location prompt.
- **Offline lake map**: every Minnesota lake outline and the lake search are inside the app, so the map, search
  and lake shapes work with no signal on the ice. The last reports the phone loaded are kept and shown, with
  their time, when there's no connection.
- Alerts and shared links open the right lake in the app.

## Differences in the apps

- **Sign-in is by email code only.** Google blocks its sign-in inside apps' web views, and Apple requires a
  "Sign in with Apple" option in any app that offers Google sign-in. The email code works the same on both.
- **Share links** point at https://icebuddy.onrender.com/, so anyone can open them.
- **App links (later):** once the apps are in the stores, publish `public/.well-known/assetlinks.json`
  (Android, needs the Play signing certificate fingerprint) and `public/.well-known/apple-app-site-association`
  (iPhone, needs the Team ID, and the Associated Domains capability turned on in Xcode). Then IceBuddy links
  open in the app on phones that have it. The Android project already asks for this.
- If the site ever moves to its own domain, change `SITE` in `src/native.js`, `icebuddyApp.site` in
  `package.json`, `APP_URL` in the two Supabase functions and the host in `android/app/src/main/AndroidManifest.xml`,
  and ship a store release, because store builds check for updates at the old address until they're updated.
