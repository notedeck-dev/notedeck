---
sourceHash: d8d079ea7feb
---

# Installation

Installers for each OS are published on [GitHub Releases](https://github.com/notedeck-dev/notedeck/releases/latest). You can also get them from [Download](/en/#download) on the top page.

| OS | Format |
|---|---|
| Windows | `.exe` (installer) / portable `.zip` / [Microsoft Store](#microsoft-store-build-windows) |
| macOS | `.dmg` (Universal — Intel and Apple Silicon) / `.zip` of the `.app` |
| Linux | `.deb` / `.AppImage` / `.tar.gz` (the app + notemaid + a systemd user unit) |
| Android | `.apk` (three builds by CPU: `arm64` / `armv7` / `x86_64`. Almost every real device is `arm64`) |

The same Release also carries standalone binaries of [notemaid](/en/docs/ai/resident), the AI's separate process, and of the [notecli](/en/docs/connect/cli) CLI (both for Linux and Apple Silicon macOS; notecli also for Windows). The app bundles notemaid, so you normally do not need them.

## Package managers

::: code-group

```powershell [winget (Windows)]
winget install NotedeckDev.NoteDeck
```

```bash [AUR (Arch Linux)]
yay -S misskey-notedeck-bin   # bundles notemaid and the user unit
yay -S notecli-bin            # when you only want the CLI
```

```bash [Nix Flake]
# The app itself is not distributed through Nix (use the AppImage or the tarball).
# The flake provides notemaid (the AI's separate process) and the CLI
nix profile install 'github:notedeck-dev/notedeck#notemaid'
nix profile install 'github:notedeck-dev/notedeck#notecli'
```

:::

To keep notemaid resident with Nix, use the flake's home-manager module (`services.notemaid.enable`). The resident toggle inside the app cannot register a binary that lives in the Nix store.

## Microsoft Store build (Windows)

On Windows you can also install NoteDeck from the [Microsoft Store](https://apps.microsoft.com/detail/9NMFMMFNF7RT). The Store signs and delivers it, so there is no "unknown publisher" warning, and the Store handles updates.

It is the same app as the installer build, with these differences:

- **No resident mode or launch at login yet.** "Keep running after the app exits" (the [resident notemaid](/en/docs/ai/resident#making-it-resident)) and launching at login are not available
- **Its data is separate from the installer build.** The Store build keeps its data in a location that belongs to the package, and uninstalling removes it (tokens stored in the OS Credential Manager remain). Details are in the [privacy policy](https://github.com/notedeck-dev/notedeck/blob/main/PRIVACY.en.md)
- **It cannot be used side by side with the installer build.** With both installed, only one runs at a time, and the one already running comes to the front

If you use the installer build (including winget), there is no need to switch. If you do switch: turn off "Keep running after the app exits" in the installer build, take a settings backup, uninstall it, install the Store build and load the backup. What comes back is deck profiles, settings such as themes and plugins, memos and AI sessions. Misskey logins and secrets such as AI API keys have to be entered again.

## Warning on first launch

The Windows and macOS installers are not code-signed yet, so you will see an "unknown publisher" warning on first launch (the [Microsoft Store build](#microsoft-store-build-windows) on Windows does not show it).

- **Windows**: on the SmartScreen dialog, click "More info" → "Run anyway"
- **macOS**: in System Settings → "Privacy & Security", choose "Open Anyway" for the blocked app (on older macOS, right-clicking the app in Finder → "Open" also works)

The missing signature is a matter of cost and review, not malicious code. Releases are built by GitHub Actions from the source in the public repository, and you can verify the hashes of the `.exe` / `.dmg` / `.deb` / `.AppImage` / `.tar.gz` with `SHA256SUMS.txt` (the standalone notemaid / notecli binaries are not listed in `SHA256SUMS.txt`).

Delivering the app without the warning requires code signing or distribution through the Microsoft Store on Windows, and notarization through the Apple Developer Program on macOS. On Windows, the Microsoft Store build is available. For the installer, we applied for free open-source code signing from [SignPath Foundation](https://signpath.org/) in November 2026 and were turned down because the project is not yet visible enough. What the review looks at is [stars on GitHub](https://github.com/notedeck-dev/notedeck), forks, and independent mentions elsewhere, and we can reapply once the project is better known. If you can help, see [the section at the bottom of the download page](/en/#store-distribution). How signing is handled is described in the [Code signing policy](/en/docs/code-signing-policy).

## Mobile

On Android, install the `.apk` directly. Pick the one that matches your device's CPU (recent devices are almost always `arm64`). If you are asked to allow installing apps from unknown sources, allow it.

With [Obtainium](https://obtainium.imranr.dev/), you can follow APK updates automatically using GitHub Releases as the source. Tap the badge below to hand a preconfigured setup to Obtainium. To add it manually, paste the repository URL `https://github.com/notedeck-dev/notedeck` into Obtainium's "Add App". The APK matching your device's CPU is picked automatically.

<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.notedeck.desktop%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fnotedeck-dev%2Fnotedeck%22%2C%22author%22%3A%22notedeck-dev%22%2C%22name%22%3A%22NoteDeck%22%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Afalse%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22NoteDeck%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22notedeck-dev%5C%22%7D%22%7D"><img src="/badge_obtainium.png" alt="Get it on Obtainium" height="48" /></a>

NoteDeck is not on Google Play or the App Store yet. Store distribution needs developer account fees and, for Google Play, participants for a closed test. If you can help, see [the section at the bottom of the download page](/en/#store-distribution).

## Updates

Desktop builds installed with an installer (`.exe` / `.dmg` / `.AppImage`) check for a new version on launch and download it. When the download finishes you see "Update ready to install" (更新の準備ができました), and a restart switches over.

The Microsoft Store build is updated by the Store. If you installed with a package manager, follow its update procedure instead (`winget upgrade`, `yay -Syu` and so on). The `.deb` / `.tar.gz` likewise need the new Release installed by hand.

The Android build has no auto-update. [Obtainium](#mobile) can notify you about new APKs on GitHub Releases and install them.

## Your data stays after uninstalling

The [Microsoft Store build](#microsoft-store-build-windows) is the exception: uninstalling it removes its data too. Take a backup first if there is anything you want to keep. The rest of this section is about the other builds.

Removing the app leaves the settings files and the note cache in your OS's application data area. To erase everything, delete the [settings folder](/en/docs/config/files#where-settings-live) and its parent, the app data folder (which holds the note cache `notecli.db` and the logs). Tokens stored in the OS keychain remain separately.

If you had [notemaid running resident](/en/docs/ai/resident#making-it-resident), turn the toggle off first (or run `notemaid service uninstall`) so that no login task is left pointing at a binary that no longer exists.
