export const APPLE_CACHE_PREFIX = "tale_apple_";
export const MAX_APPLE_CACHE_CHARS = 512 * 1024;

export function pruneAppleCache(protectedKey = null, reservedChars = 0) {
  if (typeof localStorage === "undefined") return;

  const entries = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(APPLE_CACHE_PREFIX) || key === protectedKey) continue;

    const value = localStorage.getItem(key) || "";
    let expiresAt = 0;
    try {
      expiresAt = JSON.parse(value)?.expiresAt || 0;
    } catch {
      expiresAt = 0;
    }
    entries.push({ key, size: key.length + value.length, expiresAt });
  }

  let totalChars = entries.reduce((total, entry) => total + entry.size, 0);
  entries.sort((left, right) => left.expiresAt - right.expiresAt);

  for (const entry of entries) {
    if (entry.expiresAt > Date.now() && totalChars + reservedChars <= MAX_APPLE_CACHE_CHARS) break;
    localStorage.removeItem(entry.key);
    totalChars -= entry.size;
  }
}

export function clearAppleCache() {
  if (typeof localStorage === "undefined") return;

  const keys = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(APPLE_CACHE_PREFIX)) keys.push(key);
  }
  keys.forEach(key => localStorage.removeItem(key));
}

export function isStorageQuotaError(error) {
  return error?.name === "QuotaExceededError" || error?.code === 22 || error?.code === 1014;
}
