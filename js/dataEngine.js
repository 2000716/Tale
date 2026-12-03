const MAX_CONCURRENT_REQUESTS = 2;
const REQUEST_GAP_MS = 150;
export const MAX_STALE_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const inflightRequests = new Map();
const swrRequests = new Map();
const requestQueue = [];
let activeRequests = 0;
let lastRequestStartedAt = 0;
let nextRequestAllowedAt = 0;
let queueTimer = null;

export async function resilientFetch(url, { timeoutMs = 6000, retries = 1, ...options } = {}) {
  const requestUrl = String(url);
  const existing = inflightRequests.get(requestUrl);
  if (existing) return (await existing).clone();

  const request = enqueueRequest(async () => {
    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(requestUrl, { ...options, signal: controller.signal });
        const transient = response.status === 429 || response.status >= 500;
        if (response.status === 429) nextRequestAllowedAt = Date.now() + 500;
        if (transient && attempt < retries) {
          await wait(response.status === 429 ? 500 : 250);
          attempt += 1;
          continue;
        }
        if (!response.ok) {
          const error = new Error(`Forespørselen feilet med HTTP ${response.status}.`);
          error.retryable = transient;
          throw error;
        }
        const body = await response.arrayBuffer();
        return new Response([204, 205, 304].includes(response.status) ? null : body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      } catch (error) {
        if (error.retryable === false) throw error;
        if (attempt >= retries) {
          if (controller.signal.aborted) {
            throw new Error(`Forespørselen fikk tidsavbrudd etter ${timeoutMs} ms.`);
          }
          throw error;
        }
        attempt += 1;
        await wait(250);
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }).finally(() => inflightRequests.delete(requestUrl));

  inflightRequests.set(requestUrl, request);
  return (await request).clone();
}

export async function fetchWithSWR(key, fetcherFn, {
  ttlMs = 5 * 60 * 1000,
  maxStaleMs = MAX_STALE_CACHE_AGE_MS,
  onUpdate,
  fallbackFn,
  initialData,
  initialUpdatedAt
} = {}) {
  const cached = readSWRCache(key) || (
    !isEmptyResponse(initialData) && Number.isFinite(initialUpdatedAt)
      ? { data: initialData, updatedAt: initialUpdatedAt }
      : null
  );
  const now = Date.now();
  const age = cached ? now - cached.updatedAt : Infinity;

  if (cached && age <= ttlMs) return cached.data;

  if (cached && age <= maxStaleMs) {
    revalidateSWR(key, fetcherFn, { ttlMs, onUpdate, fallbackFn }).catch(error => {
      console.warn("Bakgrunnsoppdatering av lokal cache feilet:", error);
    });
    return cached.data;
  }

  return revalidateSWR(key, fetcherFn, { ttlMs, onUpdate, fallbackFn });
}

export function observeLazySections(selector, loadCallback) {
  const sections = document.querySelectorAll(selector);
  if (!("IntersectionObserver" in window)) {
    sections.forEach(section => loadLazySection(section, loadCallback));
    return () => {};
  }

  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      loadLazySection(entry.target, loadCallback);
    });
  }, { rootMargin: "220px 0px" });

  sections.forEach(section => {
    if (section.dataset.lazyLoaded !== "true") observer.observe(section);
  });
  return () => observer.disconnect();
}

export function normalizeMediaItem(item = {}) {
  const source = item && typeof item === "object" ? item : {};
  const title = String(source.title || source.name || source.trackName || "Uten tittel");
  const sub = String(source.sub || source.author || source.artistName || source.publisher || source.subtitle || "");
  const cover = String(
    source.cover || source.coverUrl || source.image || source.imageUrl || source.thumbnail || source.itunes?.image ||
    source.enclosure?.thumbnail || source.artworkUrl600 || source.artworkUrl100 || ""
  );
  const audioUrl = String(
    source.audioUrl || source.audioURL || source.audio || source.streamUrl || source.streamURL ||
    source.mediaUrl || source.enclosureUrl || source.enclosure?.link || source.url || ""
  ).trim();

  return {
    ...source,
    id: String(source.id || source.trackId || source.collectionId || title),
    title,
    sub,
    author: String(source.author || sub),
    cover,
    coverUrl: String(source.coverUrl || cover),
    audioUrl: isValidAudioUrl(audioUrl) ? audioUrl : ""
  };
}

export function isValidAudioUrl(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  const cleaned = url.trim();
  if (/^(blob:|data:)/i.test(cleaned)) return true;
  if (!/^https?:\/\//i.test(cleaned)) return cleaned.startsWith("/");
  return /^https?:\/\/[^?#]+(?:[?#].*)?$/i.test(cleaned);
}

export function storeLocalCache(key, value) {
  if (typeof localStorage === "undefined") return false;
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    localStorage.setItem(key, serialized);
    return true;
  } catch (error) {
    if (!isStorageQuotaError(error)) {
      console.warn("Kunne ikke lagre lokal innholdscache:", error);
      return false;
    }

    try {
      return pruneLocalCache(key, typeof value === "string" ? value : JSON.stringify(value));
    } catch (cleanupError) {
      console.warn("Kunne ikke rydde lokal cache etter lagringsfeil:", cleanupError);
      return false;
    }
  }
}

async function revalidateSWR(key, fetcherFn, { ttlMs, onUpdate, fallbackFn }) {
  if (swrRequests.has(key)) return swrRequests.get(key);

  const request = (async () => {
    const stale = readSWRCache(key);
    try {
      const data = await fetcherFn();
      if (isEmptyResponse(data)) {
        if (typeof fallbackFn === "function") {
          const fallback = await fallbackFn();
          if (!isEmptyResponse(fallback)) return fallback;
        }
        if (stale) return stale.data;
        return data;
      }

      writeSWRCache(key, data, ttlMs);
      if (typeof onUpdate === "function") {
        try {
          await onUpdate(data);
        } catch (error) {
          console.warn("Kunne ikke vise oppdatert innhold:", error);
        }
      }
      return data;
    } catch (error) {
      if (typeof fallbackFn === "function") {
        try {
          const fallback = await fallbackFn();
          if (!isEmptyResponse(fallback)) return fallback;
        } catch (fallbackError) {
          console.warn("Reserveinnhold kunne ikke hentes:", fallbackError);
        }
      }
      if (stale) return stale.data;
      throw error;
    }
  })().finally(() => swrRequests.delete(key));

  swrRequests.set(key, request);
  return request;
}

function isEmptyResponse(value) {
  return value == null
    || (Array.isArray(value) && value.length === 0)
    || (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
}

function readSWRCache(key) {
  if (typeof localStorage === "undefined") return null;
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (!value || !("data" in value) || !Number.isFinite(value.updatedAt)) return null;
    return value;
  } catch (error) {
    console.warn("Kunne ikke lese lokal innholdscache:", error);
    try {
      localStorage.removeItem(key);
    } catch (removeError) {
      console.warn("Kunne ikke fjerne ugyldig lokal cache:", removeError);
    }
    return null;
  }
}

function writeSWRCache(key, data, ttlMs) {
  storeLocalCache(key, { data, updatedAt: Date.now(), expiresAt: Date.now() + ttlMs });
}

function pruneLocalCache(protectedKey, serialized) {
  const entries = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key || key === protectedKey || !/^(?:tale_apple_|tale_weekly_podcasts|tale_automatic_podcasts|tale_feed_|app_sections_cache$)/.test(key)) continue;
    const value = localStorage.getItem(key) || "";
    let timestamp = 0;
    try {
      const parsed = JSON.parse(value);
      timestamp = parsed.updatedAt || parsed.expiresAt || 0;
    } catch {
      timestamp = 0;
    }
    entries.push({ key, timestamp });
  }
  entries.sort((left, right) => left.timestamp - right.timestamp);
  for (const entry of entries) {
    localStorage.removeItem(entry.key);
    try {
      localStorage.setItem(protectedKey, serialized);
      return true;
    } catch {
      continue;
    }
  }
  try {
    localStorage.setItem(protectedKey, serialized);
    return true;
  } catch (error) {
    console.warn("Kunne ikke lagre lokal innholdscache etter opprydding:", error);
    return false;
  }
}

function isStorageQuotaError(error) {
  return error?.name === "QuotaExceededError" || error?.code === 22 || error?.code === 1014;
}

function enqueueRequest(task) {
  return new Promise((resolve, reject) => {
    requestQueue.push({ task, resolve, reject });
    drainQueue();
  });
}

function drainQueue() {
  if (queueTimer || activeRequests >= MAX_CONCURRENT_REQUESTS || requestQueue.length === 0) return;
  const delay = Math.max(
    0,
    REQUEST_GAP_MS - (Date.now() - lastRequestStartedAt),
    nextRequestAllowedAt - Date.now()
  );
  queueTimer = setTimeout(() => {
    queueTimer = null;
    if (activeRequests >= MAX_CONCURRENT_REQUESTS || requestQueue.length === 0) return;
    const next = requestQueue.shift();
    activeRequests += 1;
    lastRequestStartedAt = Date.now();
    next.task().then(next.resolve, next.reject).finally(() => {
      activeRequests -= 1;
      drainQueue();
    });
    drainQueue();
  }, delay);
}

function wait(durationMs) {
  return new Promise(resolve => setTimeout(resolve, durationMs));
}

async function loadLazySection(section, loadCallback) {
  if (section.dataset.lazyLoaded === "true" || section.dataset.lazyLoading === "true") return;
  section.dataset.lazyLoading = "true";
  try {
    await loadCallback(section);
    section.dataset.lazyLoaded = "true";
  } catch (error) {
    section.dataset.lazyError = "true";
    console.error("Kunne ikke laste en synlig innholdsseksjon:", error);
  } finally {
    delete section.dataset.lazyLoading;
  }
}
