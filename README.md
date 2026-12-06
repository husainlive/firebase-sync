# Firebase Sync for Obsidian

> **Experimental Project — Use at Your Own Risk:** This plugin is an experimental project provided as-is without warranty. Always keep independent backups of your Obsidian vault before syncing across devices.

Sync your Obsidian vault across **Desktop and Mobile** using **your own Firebase project** (Firebase Authentication + Cloud Firestore) with strict per-user security rules.

## Features

- **Bring Your Own Firebase Project (Encrypted at Rest)**: Paste your `firebaseConfig` JSON or JS snippet and encrypt it locally with your own password + confirmation (`PBKDF2-SHA256` + `AES-256-GCM`) before saving to `data.json`.
- **Private Per-User Isolation**: Uses Email & Password authentication and strict Firestore Security Rules (`request.auth.uid == userId`), so each user can only access their own synced vault.
- **Built-in Setup Guide & Copyable Rules**: View the step-by-step guide and copy the audited `firestore.rules` directly inside the plugin settings tab (or from [`firestore.rules`](./firestore.rules)), with an optional toggle to enforce `email_verified == true`.
- **Conflict-Safe 3-Way Sync**: Detects concurrent edits on multiple devices and preserves both versions by creating a timestamped conflict copy (`Note (conflict YYYY-MM-DD HH-mm-ss).md`).
- **Firestore-Only Storage**: Syncs Markdown & text notes cleanly in Cloud Firestore without needing Firebase Storage or Cloud Functions (with optional base64 sync for small attachments under 700 KB).
- **Desktop & Mobile Compatible**: Uses Web APIs (`crypto.subtle`, Obsidian `Vault` API) with no Node.js runtime dependencies (`isDesktopOnly: false`).

## Firebase Setup (Step-by-Step)

1. **Create a Firebase Project** at [console.firebase.google.com](https://console.firebase.google.com/).
2. **Add a Web App** (`</>` icon in Project Overview) and copy the `firebaseConfig` object.
3. **Enable Email/Password Authentication**:
   - Go to **Build -> Authentication -> Sign-in method -> Email/Password** and enable it.
4. **Create a Cloud Firestore Database**:
   - Go to **Build -> Firestore Database -> Create database** (Standard or Enterprise edition).
5. **Publish the Secure Rules**:
   - Open **Firestore Database -> Rules**.
   - Copy the rules from [`firestore.rules`](./firestore.rules) (or click **Copy rules** inside the plugin's Settings tab).
   - Paste them into the editor and click **Publish**.
6. **Configure Obsidian Plugin**:
   - Open **Settings -> Firebase Sync**.
   - Paste your Firebase config under **Quick paste Firebase config** and click **Load snippet** (or fill the fields manually).
   - Enter and confirm an **Encryption password**, then click **Encrypt and save config**.
   - Sign in or create your private account under **Private account (email and password)**.
   - Click **Test connection and rules** and then **Sync now**.

## Security Architecture

- All synced notes are stored under `/users/{userId}/files/{fileId}`, where `fileId` is the SHA-256 hex digest of the normalized vault-relative file path.
- Device registrations are stored under `/users/{userId}/devices/{deviceId}`.
- [`firestore.rules`](./firestore.rules) enforces:
  - Default-deny on every path outside `/users/{userId}/files/*` and `/users/{userId}/devices/*`.
  - Strict ownership (`request.auth != null && request.auth.uid == userId`), with optional `request.auth.token.email_verified == true`.
  - Strict schema validation (`hasOnly` + `hasAll`), data type checks, size limits (`<= 950,000` chars/bytes), immutable `path` on updates, and monotonic `version == resource.data.version + 1`.
- Your Firebase `firebaseConfig` (`apiKey`, `projectId`, `appId`, etc.) is encrypted with **PBKDF2-SHA256** (310,000 iterations) + **AES-256-GCM** using your chosen encryption password before being written to `data.json`. Neither your encryption password nor your Firebase account password is ever stored in `data.json`.

## Development & Building

```bash
npm install
npm run test
npm run build
```

The production build outputs `main.js` alongside `manifest.json` and `styles.css`. Copy those three files into `<YourVault>/.obsidian/plugins/firebase-sync/` to test locally in Obsidian.

For submitting to the Obsidian Community Plugins directory, see [`PUBLISHING.md`](./PUBLISHING.md).

## License

[MIT](./LICENSE)
