export function getFirestoreRulesText(requireEmailVerified: boolean): string {
  const ownerCheck = requireEmailVerified
    ? `    function isOwner(userId) {
      return isAuthenticated()
        && request.auth.uid == userId
        && request.auth.token.email_verified == true;
    }`
    : `    // Optional hardening: add \`&& request.auth.token.email_verified == true\`
    // to require email verification before allowing sync.
    function isOwner(userId) {
      return isAuthenticated() && request.auth.uid == userId;
    }`;

  return `rules_version = '2';

// ============================================================================
// Obsidian Firebase Sync - Cloud Firestore Security Rules
// ============================================================================
//
// Strictly private per-user vault sync (\`request.auth.uid == userId\`).
// No cross-user or public access is permitted anywhere in the database.
//
// Paste into: Firebase Console -> Firestore Database -> Rules -> Publish
// ============================================================================

service cloud.firestore {
  match /databases/{database}/documents {

    function isAuthenticated() {
      return request.auth != null;
    }

${ownerCheck}

    function hasRequiredFields(fields) {
      return request.resource.data.keys().hasAll(fields);
    }

    function hasOnlyAllowedFields(fields) {
      return request.resource.data.keys().hasOnly(fields);
    }

    function validStringLength(field, minLen, maxLen) {
      return request.resource.data[field] is string
        && request.resource.data[field].size() >= minLen
        && request.resource.data[field].size() <= maxLen;
    }

    function isValidSha256(value) {
      return value is string && value.matches('^[a-f0-9]{64}$');
    }

    function isValidFileId(fileId) {
      return fileId.matches('^[a-f0-9]{64}$');
    }

    function isValidDeviceId(deviceId) {
      return deviceId.matches('^[a-zA-Z0-9_-]{4,128}$');
    }

    function isValidFile(data) {
      let allowedFields = [
        'path',
        'content',
        'encoding',
        'contentHash',
        'size',
        'mtime',
        'deleted',
        'updatedBy',
        'updatedAt',
        'version'
      ];

      return hasOnlyAllowedFields(allowedFields)
        && hasRequiredFields(allowedFields)
        && validStringLength('path', 1, 1024)
        && validStringLength('content', 0, 950000)
        && data.encoding is string
        && data.encoding in ['utf8', 'base64']
        && isValidSha256(data.contentHash)
        && data.size is int
        && data.size >= 0
        && data.size <= 950000
        && data.mtime is int
        && data.mtime >= 0
        && data.deleted is bool
        && validStringLength('updatedBy', 1, 128)
        && data.updatedAt is timestamp
        && data.version is int
        && data.version >= 1;
    }

    function isValidDevice(data) {
      let allowedFields = [
        'deviceName',
        'platform',
        'lastSeenAt'
      ];

      return hasOnlyAllowedFields(allowedFields)
        && hasRequiredFields(allowedFields)
        && validStringLength('deviceName', 1, 100)
        && validStringLength('platform', 1, 40)
        && data.lastSeenAt is timestamp;
    }

    match /users/{userId} {
      match /files/{fileId} {
        allow read, delete: if isOwner(userId);

        allow create: if isOwner(userId)
          && isValidFileId(fileId)
          && isValidFile(request.resource.data);

        allow update: if isOwner(userId)
          && isValidFileId(fileId)
          && isValidFile(request.resource.data)
          && request.resource.data.path == resource.data.path
          && request.resource.data.version == resource.data.version + 1;
      }

      match /devices/{deviceId} {
        allow read, delete: if isOwner(userId);

        allow create, update: if isOwner(userId)
          && isValidDeviceId(deviceId)
          && isValidDevice(request.resource.data);
      }
    }

    match /{document=**} {
      allow read, write: if false;
    }
  }
}
`;
}
