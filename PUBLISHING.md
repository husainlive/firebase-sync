# Publishing to the Obsidian Community Plugin Directory

This repository is configured for submission to `obsidianmd/obsidian-releases`.

## Pre-Submission Checklist

- [x] `manifest.json` `id` (`firebase-sync`) uses lowercase ASCII letters and hyphens only, does not contain `obsidian`, and does not end with `plugin`.
- [x] `manifest.json` `description` ends with a period (`.`), is under 250 characters, and does not start with "This is a plugin".
- [x] `isDesktopOnly` is `false` (no Node.js or Electron-only APIs in `main.js`).
- [x] `LICENSE` (MIT) and `README.md` exist at the repository root.
- [x] `.github/workflows/release.yml` automatically builds and attaches `main.js`, `manifest.json`, and `styles.css` to GitHub Releases.
- [x] `"author"` and `"authorUrl"` in `manifest.json` point to `husainlive` and `https://github.com/husainlive/firebase-sync`.

## Steps to Publish

1. **Create a public GitHub repository** (`https://github.com/husainlive/firebase-sync`).
2. **Push the repository and create tag `1.0.0`** (must match `manifest.json` `"version"` without a `v` prefix):
   ```bash
   git init
   git add .
   git commit -m "Initial release 1.0.0"
   git branch -M main
   git remote add origin https://github.com/husainlive/firebase-sync.git
   git push -u origin main
   git tag 1.0.0
   git push origin 1.0.0
   ```
3. **Verify the GitHub Release**:
   Wait for the `Release Obsidian Plugin` GitHub Action to finish and confirm `main.js`, `manifest.json`, and `styles.css` are attached to release `1.0.0`.
4. **Open a Pull Request on `obsidianmd/obsidian-releases`**:
   - Fork `https://github.com/obsidianmd/obsidian-releases`.
   - Edit `community-plugins.json` and insert the entry below in **alphabetical order by `id`** (under `"firebase-sync"`):
     ```json
     {
       "id": "firebase-sync",
       "name": "Firebase Sync",
       "author": "husainlive",
       "description": "Sync your vault privately across devices using your own Firebase project with strict per-user Firestore security rules.",
       "repo": "husainlive/firebase-sync"
     }
     ```
   - Open the Pull Request and follow the PR template checklist.
