import { fetchWithSWR, MAX_STALE_CACHE_AGE_MS, normalizeMediaItem, resilientFetch } from "./dataEngine.js";

const FEED_CACHE_TTL = 15 * 60 * 1000;
const FEED_DESCRIPTION_CACHE_TTL = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT = 6000;
const MAX_FEED_ITEMS = 1000;
const FEED_PROXIES = [
  url => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  url => `https://corsproxy.io/?url=${encodeURIComponent(url)}`
];

export function getCachedPodcastFeed(rssUrl) {
  if (typeof rssUrl !== "string" || !rssUrl.trim()) return null;

  const cacheKey = getCacheKey(rssUrl.trim());
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    const data = cached?.data || cached;
    return data
      && Array.isArray(data.items)
      && data.feed
      && typeof data.feed === "object"
      ? { ...data, expiresAt: cached.expiresAt || data.expiresAt }
      : null;
  } catch (error) {
    console.warn("Kunne ikke lese bufret podkast-feed:", error);
    try {
      localStorage.removeItem(cacheKey);
    } catch (removeError) {
      console.warn("Kunne ikke fjerne ugyldig podkast-cache:", removeError);
    }
    return null;
  }
}

export async function fetchPodcastFeedDescription(rssUrl) {
  if (typeof rssUrl !== "string" || !rssUrl.trim()) {
    throw new Error("Podkasten mangler en RSS-adresse.");
  }
  rssUrl = rssUrl.trim();

  const cachedFeed = getCachedPodcastFeed(rssUrl);
  if (cachedFeed?.feed?.description) return cachedFeed.feed.description;

  const cacheKey = `tale_feed_description_${encodeURIComponent(rssUrl)}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiresAt > Date.now() && cached.description) return cached.description;
  } catch (error) {
    console.warn("Kunne ikke lese bufret podkastbeskrivelse:", error);
  }

  const errors = [];
  try {
    const data = await fetchWithTimeout(
      `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}&count=1`,
      response => response.json()
    );
    if (data?.status === "ok") {
      const description = data.feed?.description || data.feed?.summary || "";
      if (description) return cachePodcastDescription(cacheKey, description);
      errors.push(new Error("RSS-feeden inneholder ingen beskrivelse."));
    } else {
      errors.push(new Error(data?.message || "RSS-tjenesten returnerte ugyldige data."));
    }
  } catch (error) {
    errors.push(error);
  }

  for (const createProxyUrl of FEED_PROXIES) {
    try {
      const xmlText = await fetchWithTimeout(
        createProxyUrl(rssUrl),
        response => response.text(),
        "RSS-reserven"
      );
      const xml = new DOMParser().parseFromString(xmlText, "text/xml");
      const feed = parseXmlFeed(xml, { includeItems: false }).feed;
      const description = feed.description || "";
      if (description) return cachePodcastDescription(cacheKey, description);
      errors.push(new Error("RSS-feeden inneholder ingen beskrivelse."));
    } catch (error) {
      errors.push(error);
    }
  }

  throw new Error(`Kunne ikke hente podkastbeskrivelsen: ${errors.map(error => error.message).join("; ")}`);
}

export function fetchPodcastFeed(rssUrl, { onUpdate } = {}) {
  if (typeof rssUrl !== "string" || !rssUrl.trim()) {
    return Promise.reject(new Error("Podkasten mangler en RSS-adresse."));
  }
  rssUrl = rssUrl.trim();

  const cached = getCachedPodcastFeed(rssUrl);
  if (cached?.expiresAt > Date.now()) return Promise.resolve(cached);
  const cachedUpdatedAt = cached?.expiresAt - FEED_CACHE_TTL;
  const staleCache = Number.isFinite(cachedUpdatedAt) && Date.now() - cachedUpdatedAt <= MAX_STALE_CACHE_AGE_MS
    ? cached
    : null;
  return fetchWithSWR(getCacheKey(rssUrl), () => loadPodcastFeed(rssUrl), {
    ttlMs: FEED_CACHE_TTL,
    fallbackFn: () => staleCache,
    onUpdate,
    initialData: staleCache,
    initialUpdatedAt: cachedUpdatedAt
  });
}

async function loadPodcastFeed(rssUrl) {
  try {
    const data = await fetchWithTimeout(
      `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}&count=${MAX_FEED_ITEMS}`,
      response => response.json()
    );
    if (data?.status === "ok" && Array.isArray(data.items)) {
      return saveFeed(rssUrl, {
        feed: normalizeFeed(data.feed),
        items: data.items.slice(0, MAX_FEED_ITEMS).map(normalizeJsonItem)
      });
    }

    throw new Error(data?.message || "RSS-tjenesten returnerte ugyldige data.");
  } catch (error) {
    const errors = [error];
    for (const createProxyUrl of FEED_PROXIES) {
      try {
        const xmlText = await fetchWithTimeout(
          createProxyUrl(rssUrl),
          response => response.text(),
          "RSS-reserven"
        );
        const xml = new DOMParser().parseFromString(xmlText, "text/xml");
        const feedData = parseXmlFeed(xml);
        return saveFeed(rssUrl, feedData);
      } catch (proxyError) {
        errors.push(proxyError);
      }
    }

    throw new Error(`Kunne ikke hente RSS-feeden: ${errors.map(item => item.message).join("; ")}`);
  }
}

async function fetchWithTimeout(url, readBody, serviceName = "RSS-tjenesten") {
  try {
    const response = await resilientFetch(url, { timeoutMs: REQUEST_TIMEOUT });
    return await readBody(response);
  } catch (error) {
    throw new Error(`${serviceName}: ${error.message}`);
  }
}

function parseXmlFeed(xml, { includeItems = true } = {}) {
  if (xml.querySelector("parsererror")) throw new Error("RSS-feedens XML kunne ikke leses.");

  const channel = findDescendant(xml.documentElement, "channel")
    || (xml.documentElement?.localName === "feed" ? xml.documentElement : null);
  if (!channel) throw new Error("RSS-reserven returnerte ikke en gyldig RSS- eller Atom-feed.");

  const feedLink = childElements(channel, "link")
    .find(element => element.getAttribute("rel") !== "enclosure") || null;
  const feedImage = findElement(channel, "image");
  const feed = {
    title: childText(channel, "title"),
    description: childText(channel, "description") || childText(channel, "summary") || childText(channel, "subtitle"),
    link: feedLink?.getAttribute("href") || feedLink?.textContent?.trim() || "",
    image: childText(feedImage, "url") || feedImage?.getAttribute("href") || childText(channel, "logo"),
    author: childText(channel, "author") || childText(channel, "creator") || childText(channel, "name"),
    creator: childText(channel, "creator") || childText(channel, "author") || childText(channel, "name"),
    copyright: childText(channel, "copyright"),
    category: childText(channel, "category")
  };
  const items = includeItems
    ? [...childElements(channel, "item"), ...childElements(channel, "entry")]
      .slice(0, MAX_FEED_ITEMS)
      .map(parseXmlItem)
    : [];

  return { feed, items };
}

function cachePodcastDescription(cacheKey, description) {
  try {
    localStorage.setItem(cacheKey, JSON.stringify({
      description,
      expiresAt: Date.now() + FEED_DESCRIPTION_CACHE_TTL
    }));
  } catch (error) {
    console.warn("Kunne ikke lagre podkastbeskrivelse lokalt:", error);
  }
  return description;
}

function parseXmlItem(element) {
  const children = Array.from(element.getElementsByTagName("*"));
  const enclosure = children.find(child => child.localName === "enclosure");
  const atomEnclosure = children.find(child => child.localName === "link" && child.getAttribute("rel") === "enclosure");
  const mediaAudio = children.find(child =>
    child.localName === "content"
    && (child.getAttribute("medium") === "audio" || child.getAttribute("type")?.startsWith("audio/"))
  );
  const image = children.find(child => child.localName === "image" && child.getAttribute("href"));
  const mediaImage = children.find(child =>
    child.localName === "thumbnail"
    || (child.localName === "content" && child.getAttribute("type")?.startsWith("image/"))
  );
  const links = childElements(element, "link");
  const pageLink = links.find(child => child.getAttribute("rel") !== "enclosure");
  const description = childText(element, "encoded")
    || childText(element, "description")
    || childText(element, "summary")
    || childText(element, "content");
  const season = childText(element, "season");
  const episode = childText(element, "episode");

  return {
    title: childText(element, "title"),
    link: pageLink?.getAttribute("href") || pageLink?.textContent?.trim() || "",
    description,
    pubDate: childText(element, "pubDate") || childText(element, "published") || childText(element, "updated") || childText(element, "date"),
    thumbnail: image?.getAttribute("href")
      || image?.textContent?.trim()
      || mediaImage?.getAttribute("url")
      || mediaImage?.getAttribute("href")
      || "",
    enclosure: {
      link: enclosure?.getAttribute("url") || atomEnclosure?.getAttribute("href") || mediaAudio?.getAttribute("url") || "",
      duration: childText(element, "duration"),
      thumbnail: ""
    },
    itunes: {
      image: findElement(element, "image")?.getAttribute("href") || "",
      season,
      episode
    },
    season,
    episode
  };
}

function normalizeFeed(feed = {}) {
  if (!feed || typeof feed !== "object") feed = {};
  return {
    ...feed,
    title: feed.title || "",
    description: feed.description || feed.summary || "",
    link: feed.link || "",
    image: feed.image || "",
    author: feed.author || feed.owner || "",
    category: feed.category || ""
  };
}

function normalizeJsonItem(item = {}) {
  if (!item || typeof item !== "object") item = {};
  const enclosure = typeof item.enclosure === "string"
    ? { link: item.enclosure }
    : item.enclosure || {};
  const itunes = item.itunes || {};
  const season = itunes.season ?? item.season ?? "";
  const episode = itunes.episode ?? item.episode ?? "";

  const enclosureData = {
    ...enclosure,
    link: enclosure.link || item.enclosureUrl || "",
    duration: enclosure.duration || item.duration || "",
    thumbnail: enclosure.thumbnail || ""
  };
  return normalizeMediaItem({
    ...item,
    title: item.title || "",
    link: item.link || "",
    pubDate: item.pubDate || item.published || item.updated || "",
    description: item.description || item.content || item.summary || "",
    thumbnail: item.thumbnail || itunes.image || "",
    enclosure: enclosureData,
    itunes: { ...itunes, image: itunes.image || "", season, episode },
    season,
    episode,
    audioUrl: enclosureData.link
  });
}

function findElement(parent, localName) {
  if (!parent) return null;
  return Array.from(parent.children || []).find(element => element.localName === localName) || null;
}

function childElements(parent, localName) {
  return Array.from(parent?.children || []).filter(element => element.localName === localName);
}

function findDescendant(parent, localName) {
  return Array.from(parent?.getElementsByTagName("*") || [])
    .find(element => element.localName === localName) || null;
}

function childText(parent, localName) {
  return findElement(parent, localName)?.textContent?.trim() || "";
}

function saveFeed(rssUrl, feedData) {
  const cached = {
    ...feedData,
    expiresAt: Date.now() + FEED_CACHE_TTL
  };
  try {
    localStorage.setItem(getCacheKey(rssUrl), JSON.stringify(cached));
  } catch (error) {
    console.warn("Kunne ikke lagre podkast-feed lokalt:", error);
  }
  return cached;
}

function getCacheKey(rssUrl) {
  return `tale_feed_${encodeURIComponent(rssUrl)}`;
}
