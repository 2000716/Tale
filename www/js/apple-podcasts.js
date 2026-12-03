import { APPLE_CACHE_PREFIX, MAX_APPLE_CACHE_CHARS, clearAppleCache, isStorageQuotaError, pruneAppleCache } from "./storage-cache.js";
import { fetchWithSWR, MAX_STALE_CACHE_AGE_MS, normalizeMediaItem, resilientFetch } from "./dataEngine.js";

const API_ROOT = "https://itunes.apple.com";
const CACHE_TTL = 6 * 60 * 60 * 1000;
const SEARCH_CACHE_TTL = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT = 6000;
export const APPLE_PODCAST_EPISODES_LIMIT = 200;
const DEFAULT_EPISODE_LIMIT = 50;

export async function searchApplePodcasts(term, { country = "NO", limit = 20, onUpdate } = {}) {
  const searchTerm = String(term || "").trim();
  if (!searchTerm) return [];

  const cacheKey = `${APPLE_CACHE_PREFIX}search_${country}_${limit}_${normalizeText(searchTerm)}`;
  const cached = readCache(cacheKey);
  if (cached?.expiresAt > Date.now() && Array.isArray(cached.results)) return cached.results;
  const cachedUpdatedAt = cached?.expiresAt - SEARCH_CACHE_TTL;
  const staleResults = Number.isFinite(cachedUpdatedAt) && Date.now() - cachedUpdatedAt <= MAX_STALE_CACHE_AGE_MS
    ? cached.results
    : [];

  return fetchWithSWR(`${cacheKey}_swr`, async () => {
    const url = `${API_ROOT}/search?term=${encodeURIComponent(searchTerm)}&media=podcast&country=${encodeURIComponent(country)}&limit=${Math.max(1, Math.min(Number(limit) || 20, 200))}`;
    const data = await fetchAppleJson(url);
    if (!Array.isArray(data.results)) {
      throw new Error("Apple Podcasts returnerte ugyldige søkeresultater.");
    }

    const results = data.results.filter(result => result.collectionId);
    writeCache(cacheKey, { results }, SEARCH_CACHE_TTL);
    return results;
  }, {
    ttlMs: SEARCH_CACHE_TTL,
    onUpdate,
    fallbackFn: () => staleResults,
    initialData: staleResults,
    initialUpdatedAt: cachedUpdatedAt
  });
}

export async function fetchApplePodcastEpisodes(podcast, { limit = DEFAULT_EPISODE_LIMIT, onUpdate } = {}) {
  const collectionId = await resolveAppleCollectionId(podcast);
  const country = String(podcast?.country || "NO").toUpperCase();
  const requestedLimit = Number(limit);
  const episodeLimit = Math.max(
    1,
    Math.min(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : DEFAULT_EPISODE_LIMIT, APPLE_PODCAST_EPISODES_LIMIT)
  );
  const cacheKey = `${APPLE_CACHE_PREFIX}episodes_v2_${country}_${collectionId}_${episodeLimit}`;
  const cachedValue = readCache(cacheKey);
  const cached = cachedValue && Array.isArray(cachedValue.items)
    ? {
        ...cachedValue,
        items: cachedValue.items.map(episode => normalizeMediaItem({
          ...episode,
          audioUrl: episode.audioUrl || episode.enclosure?.link
        })).filter(episode => episode.audioUrl)
      }
    : cachedValue;
  if (cached?.expiresAt > Date.now() && Array.isArray(cached.items)) return cached;
  const cachedUpdatedAt = cached?.expiresAt - CACHE_TTL;
  const staleCache = Number.isFinite(cachedUpdatedAt) && Date.now() - cachedUpdatedAt <= MAX_STALE_CACHE_AGE_MS
    ? cached
    : null;

  return fetchWithSWR(`${cacheKey}_swr`, async () => {
    const url = `${API_ROOT}/lookup?id=${encodeURIComponent(collectionId)}&entity=podcastEpisode&limit=${episodeLimit}&country=${encodeURIComponent(country)}`;
    const data = await fetchAppleJson(url);
    if (!Array.isArray(data.results) || !data.results.length || data.resultCount === 0) {
      throw new Error(`Apple Podcasts fant ikke podkasten ${collectionId}.`);
    }

    const collection = data.results.find(result =>
      Number(result.collectionId) === Number(collectionId) && result.kind === "podcast"
    ) || data.results.find(result => result.wrapperType !== "podcastEpisode");
    const items = data.results
      .filter(result => result.wrapperType === "podcastEpisode" || result.kind === "podcast-episode")
      .map(normalizeEpisode)
      .filter(episode => episode.audioUrl);
    const feed = {
      title: collection?.collectionName || podcast?.title || podcast?.name || "",
      description: collection?.description || podcast?.description || podcast?.desc || "",
      feedUrl: collection?.feedUrl || podcast?.feedUrl || "",
      link: collection?.collectionViewUrl || podcast?.appleUrl || "",
      image: collection?.artworkUrl600 || collection?.artworkUrl100 || podcast?.cover || podcast?.coverUrl || "",
      author: collection?.artistName || podcast?.sub || podcast?.author || podcast?.artistName || "",
      category: collection?.primaryGenreName || podcast?.category || ""
    };

    const result = { collectionId: String(collectionId), feed, items };
    writeCache(cacheKey, result, CACHE_TTL);
    return { ...result, expiresAt: Date.now() + CACHE_TTL };
  }, {
    ttlMs: CACHE_TTL,
    fallbackFn: () => staleCache,
    initialData: staleCache,
    initialUpdatedAt: cachedUpdatedAt,
    onUpdate
  });
}

async function resolveAppleCollectionId(podcast) {
  const directId = getCollectionId(podcast);
  if (directId) return directId;

  const title = podcast?.title || podcast?.name || podcast?.collectionName || "";
  const artist = podcast?.artistName || podcast?.sub || podcast?.author || podcast?.publisher || "";
  const searchTerm = [title, artist].filter(Boolean).join(" ").trim();
  if (!title.trim()) {
    throw new Error("Podkasten mangler Apple-ID og tittel for Apple Podcasts-søk.");
  }

  const cacheKey = `${APPLE_CACHE_PREFIX}resolve_${normalizeText(searchTerm)}`;
  const cached = readCache(cacheKey);
  if (cached?.expiresAt > Date.now() && cached.collectionId) return cached.collectionId;

  const results = await searchApplePodcasts(searchTerm, { limit: 10 });
  const ranked = results
    .map(result => ({ result, score: scorePodcastMatch(result, title, artist) }))
    .sort((left, right) => right.score - left.score);
  const match = ranked[0];
  if (!match || match.score < 55) {
    throw new Error(`Fant ikke «${title}» i Apple Podcasts.`);
  }

  const collectionId = String(match.result.collectionId);
  writeCache(cacheKey, { collectionId }, SEARCH_CACHE_TTL);
  return collectionId;
}

function getCollectionId(podcast) {
  const candidates = [
    typeof podcast === "string" ? podcast : "",
    podcast?.appleId,
    podcast?.collectionId,
    podcast?.applePodcastId,
    podcast?.id
  ];

  for (const candidate of candidates) {
    const value = String(candidate || "");
    if (/^\d+$/.test(value)) return value;
    const prefixedId = value.match(/^(?:automatic|weekly_podcast|apple)[_-](\d+)$/i);
    if (prefixedId) return prefixedId[1];
  }

  const appleUrl = podcast?.appleUrl || podcast?.collectionViewUrl || podcast?.trackViewUrl || "";
  return appleUrl.match(/\/id(\d+)/i)?.[1] || "";
}

function normalizeEpisode(episode) {
  const image = episode.artworkUrl600 || episode.artworkUrl160 || episode.artworkUrl60 || "";
  const episodeUrl = episode.episodeUrl || "";
  const normalized = normalizeMediaItem({
    id: String(episode.trackId || episode.episodeGuid || ""),
    title: episode.trackName || "Uten tittel",
    link: episode.trackViewUrl || "",
    description: episode.description || episode.shortDescription || "",
    pubDate: episode.releaseDate || "",
    thumbnail: image,
    enclosure: {
      link: episodeUrl,
      duration: episode.trackTimeMillis ? Math.floor(episode.trackTimeMillis / 1000) : "",
      thumbnail: image
    },
    itunes: { image, season: "", episode: "" },
    duration: episode.trackTimeMillis ? Math.floor(episode.trackTimeMillis / 1000) : "",
    audioUrl: episodeUrl,
    type: "podcast"
  });
  return { ...normalized, enclosure: { ...normalized.enclosure, link: normalized.audioUrl } };
}

function scorePodcastMatch(result, title, artist) {
  const candidateTitle = normalizeText(result.collectionName || result.trackName || "");
  const expectedTitle = normalizeText(title);
  const candidateArtist = normalizeText(result.artistName || "");
  const expectedArtist = normalizeText(artist);

  let score = 0;
  if (candidateTitle === expectedTitle) score = 100;
  else if (candidateTitle.startsWith(expectedTitle) || expectedTitle.startsWith(candidateTitle)) score = 80;
  else if (candidateTitle.includes(expectedTitle) || expectedTitle.includes(candidateTitle)) score = 65;

  if (expectedArtist && candidateArtist) {
    if (candidateArtist === expectedArtist) score += 20;
    else if (candidateArtist.includes(expectedArtist) || expectedArtist.includes(candidateArtist)) score += 10;
  }
  return score;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function fetchAppleJson(url) {
  const response = await resilientFetch(url, { timeoutMs: REQUEST_TIMEOUT });
  return response.json();
}

function readCache(key) {
  if (typeof localStorage === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    console.warn("Kunne ikke lese Apple Podcasts-cache:", error);
    try {
      localStorage.removeItem(key);
    } catch (removeError) {
      console.warn("Kunne ikke fjerne ugyldig Apple Podcasts-cache:", removeError);
    }
    return null;
  }
}

function writeCache(key, value, ttl) {
  if (typeof localStorage === "undefined") return;
  const serialized = JSON.stringify({ ...value, expiresAt: Date.now() + ttl });
  const cacheSize = key.length + serialized.length;
  if (cacheSize > MAX_APPLE_CACHE_CHARS) return;

  try {
    pruneAppleCache(key, cacheSize);
    localStorage.setItem(key, serialized);
  } catch (error) {
    if (!isStorageQuotaError(error)) {
      console.warn("Kunne ikke lagre Apple Podcasts-cache:", error);
      return;
    }

    try {
      clearAppleCache();
      localStorage.setItem(key, serialized);
    } catch (retryError) {
      console.warn("Kunne ikke lagre Apple Podcasts-cache:", retryError);
    }
  }
}

