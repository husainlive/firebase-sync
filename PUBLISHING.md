# Publishing to the Obsidian Community Plugin Directory

This repository is prepared for submission on the **Obsidian Community Developer Dashboard** (`https://community.obsidian.md`).

## Pre-Submission Checklist

- [x] `manifest.json` `id` (`firebase-sync`) uses lowercase ASCII letters and hyphens only, does not contain `obsidian`, and does not end with `plugin`.
- [x] `manifest.json` `description` ends with a period (`.`), is under 250 characters, and does not start with "This is a plugin".
- [x] `isDesktopOnly` is `false` (no Node.js or Electron-only APIs in `main.js`).
- [x] `LICENSE` (MIT) and `README.md` exist at the repository root.
- [x] `.github/workflows/release.yml` automatically builds and attaches `main.js`, `manifest.json`, and `styles.css` to GitHub Releases.
- [x] `"author"` and `"authorUrl"` in `manifest.json` point to `husainlive` and `https://github.com/husainlive`.
- [x] Latest GitHub Release (`1.0.3`) is published with `main.js`, `manifest.json`, and `styles.css`.

## Submitting on community.obsidian.md

1. Go to [https://community.obsidian.md](https://community.obsidian.md) and **Sign in** with your Obsidian account.
2. Open your account profile settings, go to the **GitHub** section, and **Connect** your `husainlive` GitHub account.
3. Open **Plugins** in your dashboard and submit the repository:
   - **Repository URL:** `https://github.com/husainlive/firebase-sync`
   - **Plugin ID:** `firebase-sync`
   - **Release tag:** `1.0.3`
4. Obsidian's automated review will scan release `1.0.0` (`main.js`, `manifest.json`, `styles.css`) and publish the plugin listing upon passing.
