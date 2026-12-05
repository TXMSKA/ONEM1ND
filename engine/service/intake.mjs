// What the service never offers to read nor grants (task 070, B21a): secrets, tokens, account files and machine-local
// credentials. The earlier mind importer (discovery, classification, writing into the mind, its index and report) is gone; an
// agent asks to read through the ask card (asks.mjs) and organizes what it read by itself.
const sensitive = /(?:^|[._-])(?:auth|credentials?|secrets?|tokens?|accounts?|passwords?|private[-_]?keys?)(?:[._-]|$)|\.(?:pem|key|p12|pfx|kdbx)$/i;
export const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules', 'appdata', 'cache', 'caches', '.ssh', '.aws', '.azure', '.gnupg', '.npm', '.local', 'library', 'dist', 'build', '$recycle.bin']);
const credentialFolders = new Set(['.ssh', '.aws', '.azure', '.gnupg', '.docker', '.kube', '.config', 'machines', 'relay', 'accounts', 'credentials', 'secrets']);
const skipFiles = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|known_hosts|config\.(?:json|toml|yaml|yml)|settings\.(?:json|toml)|\.credentials.*)$/i;

// One path segment that names a secret, a token, an account file or a credential folder excludes the whole path.
export function excludedPath(file) {
  return String(file).replaceAll('\\', '/').split('/').filter(Boolean).some(part => sensitive.test(part) || skipFiles.test(part) || credentialFolders.has(part.toLowerCase()));
}

// A file whose text looks like a key or a token is refused even when its name says nothing.
export function credentialLike(text) {
  return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{16,}|AKIA[A-Z0-9]{16})\b|(?:api[_-]?key|access[_-]?token|password|secret)\s*[=:]\s*["']?[^\s"']{8,}/i.test(String(text));
}
