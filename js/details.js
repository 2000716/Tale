import { playSpecificEpisode, togglePlay, getAudioUrl, addToQueue, isPlayableAudioUrl } from './player.js';
import { state, globalAudio } from './state.js';
import { updateBottomNavVisibility, updateUrlHash } from './ui.js';
import { db } from './firebase-config.js';
import { deleteDoc, doc, getDoc, getDocs, setDoc, collection } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { shareContent, showActionToast } from './content-actions.js';
import { FEATURES } from './features.js';
import { APPLE_PODCAST_EPISODES_LIMIT, fetchApplePodcastEpisodes } from './apple-podcasts.js';
import { fetchPodcastFeed, fetchPodcastFeedDescription, getCachedPodcastFeed } from './podcast-feed.js';
import { normalizeMediaItem } from './dataEngine.js';

function escapeAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getItemDescription(item) {
  const value = item.desc || item.description || item.summary || item.about || '';
  const description = typeof value === 'string' ? value : String(value || '');
  return description.includes('Hentet via Apple Podcast API') ? '' : description;
}

// Konfigurasjon og tilstand
const NEW_EPISODE_DAYS = 3;
let currentItem = null;
let currentSeason = 1;
let hasUserSelectedSeason = false;
let fetchedEpisodes = [];
let displayedEpisodes = [];
let fetchedSeasons = [];
let currentPodcastFeed = {};
let detailsRequestId = 0;
let isPodcastFeedLoading = false;

// DOM-elementer fra index.html
const detailsPage = document.getElementById('details-page');
const closeDetailsButton = document.getElementById('details-close-btn');
const coverContainer = document.getElementById('details-cover-container');
const badgeType = document.getElementById('details-badge-type');
const titleEl = document.getElementById('details-title');
const subEl = document.getElementById('details-sub');
const descEl = document.getElementById('details-desc');
const readMoreBtn = document.getElementById('readMoreBtn');
const startPlayBtn = document.getElementById('start-play-btn');
const likeBtn = document.getElementById('details-like-btn');
const shareBtn = document.getElementById('details-share-btn');
const sourceLink = document.getElementById('details-source-link');
const detailsMetaRow = document.querySelector('.details-meta-row');
const factsSection = document.getElementById('details-facts');
const factsGrid = document.getElementById('details-facts-grid');
const recommendationsList = document.getElementById('recommendations-list');
const recommendationsContainer = document.querySelector('.recommendations-container');

const episodeListContainer = document.querySelector('.episode-list-container');
const episodeList = document.getElementById('episode-list');
const badgeEpisodes = document.getElementById('details-badge-episodes');
const seasonWrapper = document.getElementById('season-select-wrapper');
const seasonSelect = document.getElementById('season-select');

/**
 * Åpner detaljsiden og fyller ut data umiddelbart
 */
export async function openDetailsPage(item) {
  if (!item) return;
  const contentType = item.type || (
    item.appleId || item.collectionId || item.appleUrl ? 'podcast' : 'audiobook'
  );
  if (!FEATURES.audiobooks && contentType === 'audiobook') return;

  const requestId = ++detailsRequestId;
  if (detailsPage && !detailsPage.classList.contains('active')) {
    updateUrlHash('details-page');
  }

  currentItem = item;
  fetchedEpisodes = [];
  displayedEpisodes = [];
  fetchedSeasons = [];
  currentSeason = 1;
  hasUserSelectedSeason = false;
  currentPodcastFeed = {};
  isPodcastFeedLoading = contentType === 'podcast';
  syncFavoriteButton(item);

  if (detailsPage) {
    detailsPage.setAttribute('data-type', contentType);
  }

  // 1. Vis tittel, bilde og beskrivelse med en gang fra kortet
  const itemTitle = item.title || item.name || 'Uten tittel';
  const itemSub = item.sub || item.subtitle || item.author || item.publisher || item.host || '';
  const rawDesc = getItemDescription(item);

  const imageUrl = item.cover || item.coverUrl || item.image || item.imageUrl || '';
  if (sourceLink) {
    const itemSourceUrl = item.sourceUrl || item.studioUrl || item.website || item.appleUrl || '';
    sourceLink.hidden = !itemSourceUrl;
    if (itemSourceUrl) sourceLink.href = itemSourceUrl;
    else sourceLink.removeAttribute('href');
  }
  updateDetailsMetaRowVisibility();
  if (factsSection) factsSection.hidden = true;
  if (recommendationsContainer) recommendationsContainer.hidden = true;

  if (titleEl) titleEl.textContent = itemTitle;
  if (subEl) subEl.textContent = itemSub;
  setDescription(rawDesc || 'Henter informasjon...');

  if (coverContainer) {
    renderCover(imageUrl, itemTitle);
  }

  if (detailsPage) {
    detailsPage.classList.add('active');
    updateBottomNavVisibility();
  }
  renderRecommendations(item);

  if (contentType === 'podcast') {
    setupContentTypeUI(item, contentType);
    renderEpisodeSkeletons('episoder');

    fetchApplePodcastEpisodes(item, {
      limit: APPLE_PODCAST_EPISODES_LIMIT,
      onUpdate: feedData => {
        if (requestId === detailsRequestId) applyPodcastFeed(feedData, item, imageUrl);
      }
    }).then(feedData => {
      if (requestId !== detailsRequestId) return;
      applyPodcastFeed(feedData, item, imageUrl);
      if (feedData.feed?.feedUrl) {
        const cachedRssData = getCachedPodcastFeed(feedData.feed.feedUrl);
        if (cachedRssData) {
          applyRssPodcastFeed(cachedRssData, item, imageUrl);
        }
        const rssLoad = fetchPodcastFeed(feedData.feed.feedUrl, {
          onUpdate: rssData => {
            if (requestId === detailsRequestId) applyRssPodcastFeed(rssData, item, imageUrl);
          }
        }).then(rssData => {
          if (requestId !== detailsRequestId) return;
          applyRssPodcastFeed(rssData, item, imageUrl);
        }).catch(error => {
          if (requestId !== detailsRequestId) return;
          console.warn('Kunne ikke hente RSS-episodene:', error);
        });
        const hasDescription = Boolean(
          feedData.feed?.description || rawDesc || cachedRssData?.feed?.description
        );
        const descriptionLoad = !hasDescription
          ? fetchPodcastFeedDescription(feedData.feed.feedUrl).then(description => {
              if (requestId !== detailsRequestId) return;
              setDescription(description);
            }).catch(error => {
              if (requestId !== detailsRequestId) return;
              console.warn('Kunne ikke hente podkastbeskrivelsen fra RSS-feeden:', error);
              if (!currentPodcastFeed.description && !currentPodcastFeed.summary && !rawDesc) {
                setDescription('Ingen beskrivelse tilgjengelig.');
              }
            })
          : Promise.resolve();
        setupContentTypeUI(item, contentType);
        Promise.all([rssLoad, descriptionLoad]).then(() => {
          if (requestId !== detailsRequestId) return;
          isPodcastFeedLoading = false;
          setupContentTypeUI(item, contentType);
        });
      } else {
        isPodcastFeedLoading = false;
        if (!feedData.feed?.description && !rawDesc) {
          setDescription('Ingen beskrivelse tilgjengelig.');
        }
        setupContentTypeUI(item, contentType);
      }
    }).catch(error => {
      if (requestId !== detailsRequestId) return;
      console.warn('Apple Podcasts-oppslaget feilet:', error);
      isPodcastFeedLoading = false;
      setDescription(cleanHTML(rawDesc) || 'Ingen beskrivelse tilgjengelig.');
      setupContentTypeUI(item, contentType);
    });
    return;
  }

  if (!rawDesc) setDescription('Ingen beskrivelse tilgjengelig.');

  if (item.episodes && Array.isArray(item.episodes)) {
    fetchedEpisodes = item.episodes;
  } else if (item.chapters && Array.isArray(item.chapters)) {
    fetchedEpisodes = item.chapters;
  } else if (contentType === 'audiobook' && item.archiveIdentifier) {
    setupContentTypeUI(item, contentType);
    renderEpisodeSkeletons('kapitler');
    try {
      const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(item.archiveIdentifier)}`);
      if (!res.ok) throw new Error(`Internet Archive svarte med ${res.status}`);
      const data = await res.json();
      if (requestId !== detailsRequestId) return;
      const files = (data.files || [])
        .filter(file => /\.(mp3|m4b)$/i.test(file.name || ''))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));

      fetchedEpisodes = files.map((file, index) => ({
        title: file.name.replace(/\.(mp3|m4b)$/i, '').replace(/[_-]+/g, ' ') || `Kapittel ${index + 1}`,
        audioUrl: `https://archive.org/download/${encodeURIComponent(item.archiveIdentifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`,
        cover: imageUrl,
        duration: file.length || ''
      }));
    } catch (err) {
      console.error('Kunne ikke hente lydbok fra Internet Archive:', err);
    }
  } else {
    fetchedEpisodes = [];
  }

  if (requestId !== detailsRequestId) return;

  setupContentTypeUI(item, contentType);
  renderRecommendations(item);
}

function renderEpisodeSkeletons(unitName) {
  if (!episodeList) return;
  episodeList.setAttribute('aria-busy', 'true');
  if (badgeEpisodes) badgeEpisodes.textContent = `Henter ${unitName}...`;
  episodeList.innerHTML = `<div class="episode-skeleton-list" role="status" aria-label="Henter ${unitName}">
    <div class="episode-skeleton" aria-hidden="true"><span class="episode-skeleton-cover"></span><span class="episode-skeleton-copy"><i></i><i></i><i></i></span></div>
    <div class="episode-skeleton" aria-hidden="true"><span class="episode-skeleton-cover"></span><span class="episode-skeleton-copy"><i></i><i></i><i></i></span></div>
    <div class="episode-skeleton" aria-hidden="true"><span class="episode-skeleton-cover"></span><span class="episode-skeleton-copy"><i></i><i></i><i></i></span></div>
  </div>`;
}

function applyPodcastFeed(data, item, imageUrl) {
  currentPodcastFeed = data.feed || {};
  const appleDescription = data.feed?.description || data.feed?.summary || '';
  const description = appleDescription || getItemDescription(item);
  setDescription(description || (data.feed?.feedUrl ? 'Henter beskrivelse...' : 'Ingen beskrivelse tilgjengelig.'));

  const feedTitle = typeof data.feed?.title === 'string' ? data.feed.title.trim() : '';
  if (feedTitle && titleEl) titleEl.textContent = feedTitle;
  const feedAuthor = data.feed?.author || data.feed?.owner || '';
  if (feedAuthor && subEl) subEl.textContent = feedAuthor;
  const feedImage = data.feed?.image || '';
  if (feedImage && coverContainer) renderCover(feedImage, feedTitle || item.title || 'Podkast');

  const sourceUrl = item.sourceUrl || item.studioUrl || item.website || data.feed?.link || '';
  if (sourceUrl && sourceLink) {
    sourceLink.href = sourceUrl;
    sourceLink.hidden = false;
  }
  updateDetailsMetaRowVisibility();

  fetchedEpisodes = data.items.map(ep => normalizeMediaItem({
    ...ep,
    title: ep.title || "Uten tittel",
    id: ep.id || ep.title || "",
    audioUrl: ep.enclosure?.link || ep.audioUrl || "",
    cover: ep.thumbnail || ep.itunes?.image || ep.enclosure?.thumbnail || imageUrl || feedImage,
    duration: ep.enclosure?.duration || ep.duration || "",
    pubDate: ep.pubDate || "",
    description: ep.description || ep.summary || ep.content || "",
    season: normalizeSeason(ep.itunes?.season ?? ep.season),
    episode: ep.itunes?.episode || ep.episode || ""
  })).filter(episode => isPlayableAudioUrl(episode.audioUrl))
    .map((episode, index) => ({ ...episode, sourceIndex: index }))
    .sort((left, right) => {
      const leftDate = Date.parse(left.pubDate);
      const rightDate = Date.parse(right.pubDate);
      const hasLeftDate = Number.isFinite(leftDate);
      const hasRightDate = Number.isFinite(rightDate);
      if (hasLeftDate && hasRightDate) return rightDate - leftDate || left.sourceIndex - right.sourceIndex;
      if (hasLeftDate) return -1;
      if (hasRightDate) return 1;
      return left.sourceIndex - right.sourceIndex;
    })
    .map(({ sourceIndex, ...episode }) => episode);

  fetchedSeasons = [...new Set(fetchedEpisodes.map(ep => ep.season).filter(Number.isInteger))]
    .sort((a, b) => a - b);
  if (!hasUserSelectedSeason || !fetchedSeasons.includes(currentSeason)) {
    currentSeason = fetchedSeasons[fetchedSeasons.length - 1]
      ?? (fetchedEpisodes.some(episode => !Number.isInteger(episode.season)) ? null : 1);
  }
  renderPodcastFacts(item);
}

function applyRssPodcastFeed(data, item, imageUrl) {
  currentPodcastFeed = { ...currentPodcastFeed, ...(data.feed || {}) };
  const feedDescription = data.feed?.description || data.feed?.summary || '';
  if (feedDescription) setDescription(feedDescription);
  const appleEpisodes = new Map(fetchedEpisodes.map(episode => [
    normalizeEpisodeTitle(episode.title),
    episode
  ]));
  const rssEpisodes = data.items.map((episode, index) => {
    const appleEpisode = appleEpisodes.get(normalizeEpisodeTitle(episode.title));
    return {
      ...appleEpisode,
      ...episode,
      id: appleEpisode?.id || episode.id || episode.guid || episode.title || `episode-${index}`,
      audioUrl: episode.enclosure?.link || episode.audioUrl || appleEpisode?.audioUrl || '',
      cover: episode.thumbnail || episode.itunes?.image || appleEpisode?.cover || imageUrl,
      duration: episode.enclosure?.duration || episode.duration || appleEpisode?.duration || '',
      pubDate: episode.pubDate || appleEpisode?.pubDate || '',
      description: episode.description || appleEpisode?.description || '',
      season: normalizeSeason(episode.itunes?.season ?? episode.season) ?? appleEpisode?.season ?? null,
      episode: episode.itunes?.episode || episode.episode || appleEpisode?.episode || ''
    };
  }).map(episode => normalizeMediaItem(episode))
    .filter(episode => isPlayableAudioUrl(episode.audioUrl));

  if (rssEpisodes.length) fetchedEpisodes = rssEpisodes;
  fetchedSeasons = [...new Set(fetchedEpisodes.map(ep => ep.season).filter(Number.isInteger))]
    .sort((a, b) => a - b);
  if (!hasUserSelectedSeason || !fetchedSeasons.includes(currentSeason)) {
    currentSeason = fetchedSeasons[fetchedSeasons.length - 1]
      ?? (fetchedEpisodes.some(episode => !Number.isInteger(episode.season)) ? null : 1);
  }
  renderPodcastFacts(item);
}

function normalizeEpisodeTitle(title) {
  return String(title || '').trim().toLocaleLowerCase('no-NO').replace(/\s+/g, ' ');
}

function setDescription(value) {
  if (!descEl) return;
  descEl.textContent = cleanHTML(value) || 'Ingen beskrivelse tilgjengelig.';
  descEl.style.maxHeight = '80px';
  if (readMoreBtn) {
    readMoreBtn.textContent = 'Se mer';
    readMoreBtn.setAttribute('aria-expanded', 'false');
    readMoreBtn.style.display = 'none';
    requestAnimationFrame(updateReadMoreVisibility);
  }
}

function renderCover(imageUrl, title) {
  if (!coverContainer) return;
  coverContainer.replaceChildren();
  if (!imageUrl) {
    coverContainer.innerHTML = '<div class="details-cover-fallback"><i class="fa-solid fa-headphones" aria-hidden="true"></i></div>';
    return;
  }

  const image = document.createElement('img');
  image.src = imageUrl;
  image.alt = title;
  image.className = 'details-cover-img';
  image.addEventListener('error', () => {
    const fallback = document.createElement('div');
    fallback.className = 'details-cover-fallback';
    fallback.innerHTML = '<i class="fa-solid fa-headphones" aria-hidden="true"></i>';
    image.replaceWith(fallback);
  }, { once: true });
  coverContainer.appendChild(image);
}

function updateReadMoreVisibility() {
  if (!descEl || !readMoreBtn) return;
  readMoreBtn.style.display = descEl.scrollHeight > descEl.clientHeight + 1 ? 'block' : 'none';
}

function normalizeSeason(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const season = Number(String(value).trim());
  return Number.isInteger(season) && season >= 0 ? season : null;
}

function renderFacts(facts) {
  if (!factsSection || !factsGrid) return;
  const rows = [
    ['Skaper', facts.creator],
    ['År i produksjon', facts.years],
    ['Episoder', facts.episodes],
    ['Copyright', facts.copyright]
  ].filter(([, value]) => value);

  if (!rows.length) {
    factsSection.hidden = true;
    return;
  }
  factsGrid.innerHTML = rows.map(([label, value]) => `
    <div class="details-fact">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
    </div>
  `).join('');
  factsSection.hidden = false;
}

function renderPodcastFacts(item) {
  const years = fetchedEpisodes
    .map(episode => Date.parse(episode.pubDate || ''))
    .filter(Number.isFinite)
    .map(timestamp => new Date(timestamp).getFullYear());
  const firstYear = years.length ? Math.min(...years) : null;
  const lastYear = years.length ? Math.max(...years) : null;

  renderFacts({
    creator: currentPodcastFeed.creator || currentPodcastFeed.author || currentPodcastFeed.owner
      || item.author || item.artistName || item.publisher || item.host || '',
    years: firstYear ? (firstYear === lastYear ? String(firstYear) : `${firstYear}–${lastYear}`) : '',
    episodes: fetchedEpisodes.length ? String(fetchedEpisodes.length) : '',
    copyright: currentPodcastFeed.copyright || item.copyright || 'Ikke oppgitt'
  });
}

function updateDetailsMetaRowVisibility() {
  if (!detailsMetaRow) return;
  detailsMetaRow.hidden = Boolean(
    sourceLink?.hidden && (fetchedSeasons.length === 0 || isPodcastFeedLoading)
  );
}

function renderRecommendations(item) {
  if (!recommendationsList || !recommendationsContainer) return;

  const explicit = Array.isArray(item.recommendations) ? item.recommendations : [];
  const related = [...document.querySelectorAll('.book-card[data-item-key]')]
    .map(card => window[card.dataset.itemKey])
    .filter(candidate => candidate && candidate.title !== item.title && (candidate.type || 'podcast') === (item.type || 'podcast'));
  const candidates = [...explicit, ...related]
    .map(candidate => typeof candidate === 'string' ? { title: candidate } : candidate)
    .filter((candidate, index, list) =>
      candidate?.title &&
      (FEATURES.audiobooks || candidate.type !== 'audiobook') &&
      list.findIndex(other => other.title === candidate.title) === index
    )
    .slice(0, 6);

  if (!candidates.length) return;
  recommendationsList.innerHTML = candidates.map(candidate => {
    const cover = candidate.cover || candidate.coverUrl || candidate.image || '';
    return `<button class="recommendation-card" type="button" data-recommendation-title="${escapeAttr(candidate.title)}">
      <span class="recommendation-cover">${cover ? `<img src="${escapeAttr(cover)}" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.style.visibility='hidden'">` : '<i class="fa-solid fa-headphones"></i>'}</span>
      <strong>${escapeHtml(candidate.title)}</strong>
      <span>${escapeHtml(candidate.sub || candidate.author || candidate.publisher || '')}</span>
    </button>`;
  }).join('');
  recommendationsList.querySelectorAll('[data-recommendation-title]').forEach(button => {
    button.addEventListener('click', () => {
      const next = candidates.find(candidate => candidate.title === button.dataset.recommendationTitle);
      if (next) openDetailsPage(next);
    });
  });
  recommendationsContainer.hidden = false;
}

export const openDetailsView = openDetailsPage;

function setupContentTypeUI(item, type) {
  const audioUrl = getAudioUrl(item);
  if (startPlayBtn) {
    startPlayBtn.disabled = false;
    startPlayBtn.removeAttribute('title');
  }

  if (type === 'radio') {
    if (badgeType) badgeType.textContent = 'Direkte Radio';
    if (seasonWrapper) seasonWrapper.style.display = 'none';
    if (episodeListContainer) episodeListContainer.style.display = 'none';

    if (startPlayBtn) {
      startPlayBtn.onclick = () => {
        playSpecificEpisode({
          title: item.title || item.name,
          sub: item.sub || item.author || 'Direkte Radio',
          audioUrl: audioUrl,
          cover: item.cover || item.coverUrl || item.image || '',
          isRadio: true,
          type: 'radio'
        }, 0);
      };
    }

  } else if (type === 'audiobook') {
    if (badgeType) badgeType.textContent = 'Lydbok';
    if (seasonWrapper) seasonWrapper.style.display = 'none';
    if (episodeListContainer) episodeListContainer.style.display = 'flex';

    if (startPlayBtn) {
      startPlayBtn.disabled = false;
      startPlayBtn.onclick = () => {
        const first = fetchedEpisodes[0] || { title: item.title, audioUrl: audioUrl, cover: item.cover };
        playSpecificEpisode({
          title: first.title || item.title,
          sub: item.sub || item.author || '',
          audioUrl: first.audioUrl || audioUrl,
          cover: first.cover || item.cover || item.coverUrl,
          type: 'audiobook'
        }, 0);
      };
    }

    renderEpisodesOrChapters(fetchedEpisodes, 'kapitler');

  } else {
    if (badgeType) badgeType.textContent = 'Podkast';
    if (episodeListContainer) episodeListContainer.style.display = 'flex';
    if (seasonWrapper && seasonSelect && fetchedSeasons.length && !isPodcastFeedLoading) {
      seasonWrapper.style.display = 'flex';
      seasonSelect.disabled = false;
      const options = fetchedSeasons
        .slice()
        .sort((left, right) => right - left)
        .map(season => `<option value="${season}">Sesong ${season}</option>`);
      if (fetchedEpisodes.some(episode => !Number.isInteger(episode.season))) {
        options.push('<option value="unseasoned">Andre episoder</option>');
      }
      seasonSelect.innerHTML = options.join('');
      seasonSelect.value = currentSeason === null ? 'unseasoned' : String(currentSeason);
      seasonSelect.onchange = () => {
        hasUserSelectedSeason = true;
        currentSeason = seasonSelect.value === 'unseasoned'
          ? null
          : Number(seasonSelect.value);
        updatePodcastList();
      };
    } else if (seasonWrapper) {
      seasonWrapper.style.display = 'none';
    }
    updateDetailsMetaRowVisibility();

    if (startPlayBtn) {
      const firstEpisode = getFilteredEpisodes()[0];
      const firstAudioUrl = firstEpisode
        ? getEpisodeAudioUrl(firstEpisode, 'episoder')
        : '';
      const canPlayFirst = isPlayableAudioUrl(firstAudioUrl);
      startPlayBtn.disabled = !canPlayFirst;
      startPlayBtn.title = canPlayFirst ? 'Spill av nyeste episode' : 'Ingen lydkilde tilgjengelig';
      startPlayBtn.onclick = () => {
        const target = getFilteredEpisodes()[0];
        const targetAudioUrl = target
          ? getEpisodeAudioUrl(target, 'episoder')
          : '';
        if (!isPlayableAudioUrl(targetAudioUrl)) return;
        if (episodeMatchesItem(state.selectedItem, target) && globalAudio.src) {
          togglePlay();
          return;
        }
        playSpecificEpisode({
          id: target?.id || target?.title || item.title,
          title: target?.title || item.title,
          sub: item.sub || item.author || '',
          audioUrl: targetAudioUrl,
          cover: target?.cover || item.cover || item.coverUrl,
          type: 'podcast'
        }, 0);
      };
    }

    updatePodcastList();
  }
}

function getFilteredEpisodes() {
  if (fetchedSeasons.length) {
    return fetchedEpisodes.filter(episode => currentSeason === null
      ? !Number.isInteger(episode.season)
      : episode.season === currentSeason
    );
  }
  return fetchedEpisodes;
}

function updatePodcastList() {
  const episodes = getFilteredEpisodes();
  renderEpisodesOrChapters(episodes, 'episoder');
  if (startPlayBtn) {
    const firstEpisode = episodes[0];
    const audioUrl = firstEpisode ? getEpisodeAudioUrl(firstEpisode, 'episoder') : '';
    const canPlay = isPlayableAudioUrl(audioUrl);
    startPlayBtn.disabled = !canPlay;
    startPlayBtn.title = canPlay ? 'Spill av nyeste episode i valgt sesong' : 'Ingen lydkilde tilgjengelig';
  }
}

function renderEpisodesOrChapters(items, unitName) {
  if (!episodeList) return;
  episodeList.setAttribute('aria-busy', 'false');

  if (!items || items.length === 0) {
    displayedEpisodes = [];
    episodeList.innerHTML = `<div class="loading-episodes">Ingen ${unitName} tilgjengelig.</div>`;
    if (badgeEpisodes) badgeEpisodes.textContent = `0 ${unitName}`;
    return;
  }

  if (badgeEpisodes) {
    badgeEpisodes.textContent = `${items.length} ${unitName}`;
  }
  displayedEpisodes = items;

  const fallbackCover = currentItem?.cover || currentItem?.coverUrl || currentItem?.image || '';
  const latestEpisode = unitName === 'episoder'
    ? fetchedEpisodes.reduce((latest, episode) => {
        const timestamp = Date.parse(episode.pubDate || '');
        return Number.isFinite(timestamp) && (!latest || timestamp > Date.parse(latest.pubDate || ''))
          ? episode
          : latest;
      }, null)
    : null;

  const renderEpisode = (ep, index) => {
    const durationText = ep.duration ? parseDuration(ep.duration) : '';
    const descText = escapeHtml(cleanHTML(ep.description || ep.summary || ''));
    const epCover = ep.cover || fallbackCover;
    const isNew = ep === latestEpisode && isNewEpisode(ep.pubDate);
    const episodeTitle = ep.title || `Episode ${index + 1}`;
    const episodeAudioUrl = getEpisodeAudioUrl(ep, unitName);
    const canPlay = isPlayableAudioUrl(episodeAudioUrl);

    return `
      <div class="episode-item${isNew ? ' is-new' : ''}" data-index="${index}">
        <div class="episode-info">
          ${ep.pubDate ? `<div class="episode-pub-date">${formatDate(ep.pubDate)}</div>` : ''}
          <div class="episode-title">${escapeHtml(episodeTitle)} ${isNew ? '<span class="episode-new-badge"><i class="fa-solid fa-sparkles" aria-hidden="true"></i> NY</span>' : ''}</div>
          ${descText ? `<div class="ep-desc">${descText}</div>` : ''}
          <button class="episode-play-button" type="button" aria-label="Spill av ${escapeAttr(episodeTitle)}${durationText ? `, ${escapeAttr(durationText)}` : ''}" ${canPlay ? '' : 'disabled'}>
            <i class="fa-solid fa-play" aria-hidden="true"></i>
            ${durationText ? `<span>${escapeHtml(durationText)}</span>` : ''}
          </button>
          <div class="episode-progress" role="progressbar" aria-label="Avspillingsfremdrift for ${escapeAttr(episodeTitle)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden>
            <span></span>
          </div>
        </div>
        <div class="episode-side">
          <div class="episode-thumb">
            ${epCover
              ? `<img src="${escapeAttr(epCover)}" alt="${escapeAttr(episodeTitle)}" loading="lazy" decoding="async" onerror="this.onerror=null;this.parentElement.innerHTML='<i class=\\'fa-solid fa-podcast\\'></i>'">`
              : '<i class="fa-solid fa-podcast"></i>'}
          </div>
          <div class="episode-actions">
            <div class="episode-menu-wrap">
              <button class="btn-episode-menu" type="button" aria-label="Flere valg for ${escapeAttr(episodeTitle)}" aria-haspopup="menu" aria-expanded="false" ${canPlay ? '' : 'disabled'}>
                <i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>
              </button>
              <div class="episode-menu" role="menu" hidden>
                <button type="button" role="menuitem" data-episode-action="queue">Legg til i kø</button>
                <button type="button" role="menuitem" data-episode-action="play-next">Spill av som neste</button>
                <button type="button" role="menuitem" data-episode-action="share">Del episode</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  };

  episodeList.innerHTML = items.map(renderEpisode).join('');

  episodeList.querySelectorAll('.btn-episode-menu').forEach((menuButton) => {
    menuButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const menu = menuButton.nextElementSibling;
      const shouldOpen = menu.hidden;
      episodeList.querySelectorAll('.episode-menu').forEach(otherMenu => {
        otherMenu.hidden = true;
        otherMenu.previousElementSibling.setAttribute('aria-expanded', 'false');
      });
      menu.hidden = !shouldOpen;
      menuButton.setAttribute('aria-expanded', String(shouldOpen));
    });
  });

  episodeList.querySelectorAll('.episode-menu [data-episode-action]').forEach((actionButton) => {
    actionButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const row = actionButton.closest('.episode-item');
      const selected = items[Number(row?.dataset.index)];
      if (!selected) return;

      if (actionButton.dataset.episodeAction === 'share') {
        shareContent({
          ...selected,
          title: selected.title || currentItem.title,
          sub: currentItem.sub || currentItem.author || '',
          cover: selected.cover || fallbackCover
        });
      } else {
        const playNext = actionButton.dataset.episodeAction === 'play-next';
        const added = addToQueue(createEpisodeQueueItem(selected, unitName, fallbackCover), { playNext });
        showActionToast(added
          ? (playNext ? 'Lagt først i køen.' : 'Lagt til i kø.')
          : 'Kunne ikke legge til i kø.');
      }
      actionButton.closest('.episode-menu').hidden = true;
      actionButton.closest('.episode-menu').previousElementSibling.setAttribute('aria-expanded', 'false');
    });
  });

  episodeList.querySelectorAll('.episode-play-button').forEach(playButton => {
    playButton.addEventListener('click', event => {
      event.stopPropagation();
      const selected = items[Number(playButton.closest('.episode-item')?.dataset.index)];
      if (selected) playEpisode(selected, unitName, fallbackCover);
    });
  });

  const episodeRows = episodeList.querySelectorAll('.episode-item');
  episodeRows.forEach((row) => {
    row.addEventListener('click', () => {
      const idx = Number(row.getAttribute('data-index'));
      const selected = items[idx];

      if (selected) {
        playEpisode(selected, unitName, fallbackCover);
      }
    });
  });

  updateEpisodeProgress();
}

function playEpisode(episode, unitName, fallbackCover) {
  const audioUrl = getEpisodeAudioUrl(episode, unitName);
  if (!isPlayableAudioUrl(audioUrl)) return;

  const isCurrentEpisode = episodeMatchesItem(state.selectedItem, episode);
  if (isCurrentEpisode && globalAudio.src) {
    togglePlay();
    return;
  }

  playSpecificEpisode({
    id: episode.id || episode.title,
    title: episode.title || currentItem.title,
    sub: currentItem.sub || currentItem.author || '',
    audioUrl,
    cover: episode.cover || fallbackCover,
    type: unitName === 'kapitler' ? 'audiobook' : 'podcast'
  }, 0);
}

function createEpisodeQueueItem(episode, unitName, fallbackCover) {
  return {
    id: episode.id || episode.title,
    title: episode.title || currentItem.title,
    sub: currentItem.sub || currentItem.author || '',
    audioUrl: getEpisodeAudioUrl(episode, unitName),
    cover: episode.cover || fallbackCover,
    type: unitName === 'kapitler' ? 'audiobook' : 'podcast',
    pubDate: episode.pubDate
  };
}

function updateEpisodeProgress() {
  if (!episodeList) return;
  const selected = state.selectedItem;
  const duration = globalAudio.duration;
  const hasProgress = Number.isFinite(duration) && duration > 0;

  episodeList.querySelectorAll('.episode-item').forEach(row => {
    const episode = displayedEpisodes[Number(row.dataset.index)];
    const isPlayingEpisode = episodeMatchesItem(selected, episode);
    const playButton = row.querySelector('.episode-play-button');
    const playIcon = playButton?.querySelector('i');
    if (playButton && playIcon) {
      const isActivelyPlaying = isPlayingEpisode && !globalAudio.paused && !globalAudio.ended;
      playIcon.className = isActivelyPlaying
        ? 'fa-solid fa-pause'
        : 'fa-solid fa-play';
      playButton.setAttribute(
        'aria-label',
        `${isActivelyPlaying ? 'Pause' : 'Spill av'} ${episode?.title || 'episode'}`.trim()
      );
    }

    const progressBar = row.querySelector('.episode-progress');
    if (!progressBar) return;
    const savedProgress = isPlayingEpisode && globalAudio.ended
      ? null
      : getSavedEpisodeProgress(episode);
    const useLiveProgress = isPlayingEpisode && hasProgress && !globalAudio.ended && globalAudio.currentTime > 0;
    const currentTime = useLiveProgress ? globalAudio.currentTime : savedProgress?.currentTime || 0;
    const totalDuration = useLiveProgress ? duration : savedProgress?.duration || 0;
    const hasIncompleteProgress = totalDuration > 0 && currentTime > 0 && currentTime < totalDuration;
    progressBar.hidden = !hasIncompleteProgress;
    if (!hasIncompleteProgress) return;

    const progress = Math.max(0, Math.min(100, (currentTime / totalDuration) * 100));
    progressBar.setAttribute('aria-valuenow', String(Math.round(progress)));
    progressBar.querySelector('span').style.width = `${progress}%`;
  });

  const latestEpisode = getFilteredEpisodes()[0];
  if (startPlayBtn && episodeMatchesItem(selected, latestEpisode)) {
    const isActivelyPlaying = !globalAudio.paused && !globalAudio.ended;
    let icon = startPlayBtn.querySelector('i');
    let label = startPlayBtn.querySelector('span');
    if (!icon || !label) {
      startPlayBtn.innerHTML = '<i class="fa-solid fa-play" aria-hidden="true"></i> <span>Spill av</span>';
      icon = startPlayBtn.querySelector('i');
      label = startPlayBtn.querySelector('span');
    }
    icon.className = isActivelyPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play';
    label.textContent = isActivelyPlaying ? 'Pause' : 'Spill av';
    startPlayBtn.setAttribute('aria-label', isActivelyPlaying ? 'Pause nyeste episode' : 'Spill av nyeste episode');
  }
}

function episodeMatchesItem(item, episode) {
  if (!item || !episode) return false;
  const audioUrl = getEpisodeAudioUrl(episode, 'episoder');
  const episodeId = episode.id || episode.title;
  const sameAudio = Boolean(audioUrl && item.audioUrl === audioUrl);
  const sameStableId = Boolean(episode.id && episode.id !== episode.title && item.id === episode.id);
  const sameFallbackId = Boolean(
    episodeId && item.id === episodeId && item.sub === (currentItem?.sub || currentItem?.author || '')
  );
  return sameAudio || sameStableId || sameFallbackId;
}

function getSavedEpisodeProgress(episode) {
  if (!episode || !state.userHistory) return null;
  const keys = [...new Set([episode.id, episode.title].filter(Boolean).map(value =>
    String(value).replace(/[^a-zA-Z0-9-_]/g, '_')
  ))];
  for (const key of keys) {
    const progress = state.userHistory[key];
    const currentTime = Number(progress?.currentTime);
    const duration = Number(progress?.duration);
    if (Number.isFinite(currentTime) && Number.isFinite(duration) && currentTime > 0 && currentTime < duration) {
      return { currentTime, duration };
    }
  }
  return null;
}

['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'pause', 'emptied', 'ended'].forEach(eventName => {
  globalAudio.addEventListener(eventName, updateEpisodeProgress);
});

function getEpisodeAudioUrl(episode, unitName) {
  if (episode?.audioUrl || episode?.audioURL || episode?.enclosure?.link) {
    return episode.audioUrl || episode.audioURL || episode.enclosure.link;
  }
  return unitName === 'kapitler' && episode ? getAudioUrl(episode) : '';
}

function isNewEpisode(pubDate) {
  const timestamp = Date.parse(pubDate || '');
  if (!Number.isFinite(timestamp)) return false;
  const age = Date.now() - timestamp;
  return age >= 0 && age <= NEW_EPISODE_DAYS * 24 * 60 * 60 * 1000;
}

export function closeDetailsPage() {
  const shouldReturn = history.state?.route === 'details-page' || window.location.hash === '#details-page';
  if (detailsPage) {
    detailsPage.classList.remove('active');
    detailsPage.style.removeProperty('--details-y-offset');
    detailsPage.style.transition = '';
  }
  updateBottomNavVisibility();
  if (shouldReturn && history.length > 1) history.back();
}

function favoriteCollectionPath() {
  const path = ['users', state.currentUser.uid];
  if (state.currentProfile?.id && state.currentProfile.id !== 'default') {
    path.push('profiles', state.currentProfile.id);
  }
  path.push('favorites');
  return path;
}

function favoriteRef(item) {
  if (!state.currentUser || !item) return null;
  const sourceId = item.id || item.archiveIdentifier || item.title || item.name || 'untitled';
  let hash = 2166136261;
  for (const character of String(sourceId)) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  }
  const favoriteId = (hash >>> 0).toString(36);
  return doc(db, ...favoriteCollectionPath(), favoriteId);
}

function setFavoriteButton(isFavorite) {
  if (!likeBtn) return;
  const icon = likeBtn.querySelector('i');
  likeBtn.classList.toggle('is-favorite', isFavorite);
  likeBtn.setAttribute('aria-pressed', String(isFavorite));
  likeBtn.setAttribute('aria-label', isFavorite ? 'Fjern fra favoritter' : 'Legg til som favoritt');
  likeBtn.title = isFavorite ? 'Fjern fra favoritter' : 'Legg til som favoritt';
  if (icon) icon.className = isFavorite ? 'fa-solid fa-heart' : 'fa-regular fa-heart';
}

async function syncFavoriteButton(item) {
  if (!likeBtn) return;
  likeBtn.disabled = !state.currentUser;
  if (!state.currentUser) {
    setFavoriteButton(false);
    return;
  }

  try {
    const favorite = await getDoc(favoriteRef(item));
    if (currentItem === item) setFavoriteButton(favorite.exists());
  } catch (error) {
    console.error('Kunne ikke hente favorittstatus:', error);
  }
}

export async function loadUserFavorites() {
  if (!state.currentUser) return [];
  const snapshot = await getDocs(collection(db, ...favoriteCollectionPath()));
  return snapshot.docs.map(favorite => ({ favoriteId: favorite.id, ...favorite.data() }))
    .sort((a, b) => (a.title || '').localeCompare(b.title || '', 'no'));
}

export async function removeUserFavorite(favoriteId) {
  if (!state.currentUser || !favoriteId) return;
  await deleteDoc(doc(db, ...favoriteCollectionPath(), favoriteId));
}

closeDetailsButton?.addEventListener('click', closeDetailsPage);

document.addEventListener('click', (event) => {
  if (!event.target.closest('#episode-list .episode-menu-wrap')) closeEpisodeMenus();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const openMenu = episodeList?.querySelector('.episode-menu:not([hidden])');
  if (!openMenu) return;
  const menuButton = openMenu.previousElementSibling;
  closeEpisodeMenus();
  menuButton.focus();
});

function closeEpisodeMenus() {
  episodeList?.querySelectorAll('.episode-menu:not([hidden])').forEach(menu => {
    menu.hidden = true;
    menu.previousElementSibling.setAttribute('aria-expanded', 'false');
  });
}

if (likeBtn) {
  likeBtn.addEventListener('click', async () => {
    if (!state.currentUser) {
      showActionToast('Logg inn for å lagre favoritter.');
      return;
    }

    const reference = favoriteRef(currentItem);
    if (!reference) return;
    likeBtn.disabled = true;
    try {
      const favorite = await getDoc(reference);
      if (favorite.exists()) {
        await deleteDoc(reference);
        setFavoriteButton(false);
        showActionToast('Fjernet fra favoritter.');
      } else {
        await setDoc(reference, {
          id: String(currentItem.id || currentItem.archiveIdentifier || currentItem.title || ''),
          title: currentItem.title || currentItem.name || 'Uten tittel',
          sub: currentItem.sub || currentItem.subtitle || currentItem.author || currentItem.publisher || '',
          cover: currentItem.cover || currentItem.coverUrl || currentItem.image || currentItem.imageUrl || '',
          desc: currentItem.desc || currentItem.description || currentItem.summary || '',
          type: currentItem.type || (
            currentItem.appleId || currentItem.collectionId || currentItem.appleUrl
              ? 'podcast'
              : 'audiobook'
          ),
          appleId: currentItem.appleId || currentItem.collectionId || '',
          appleUrl: currentItem.appleUrl || '',
          sourceUrl: currentItem.sourceUrl || currentItem.studioUrl || currentItem.website || '',
          audioUrl: getAudioUrl(currentItem)
        });
        setFavoriteButton(true);
        showActionToast('Lagt til i favoritter.');
      }
    } catch (error) {
      console.error('Kunne ikke oppdatere favoritter:', error);
      showActionToast('Favoritten kunne ikke lagres. Prøv igjen.');
    } finally {
      likeBtn.disabled = false;
    }
  });
}

if (shareBtn) shareBtn.addEventListener('click', () => shareContent(currentItem));

if (readMoreBtn && descEl) {
  readMoreBtn.addEventListener('click', () => {
    if (descEl.style.maxHeight === 'none') {
      descEl.style.maxHeight = '80px';
      readMoreBtn.textContent = 'Se mer';
      readMoreBtn.setAttribute('aria-expanded', 'false');
      requestAnimationFrame(updateReadMoreVisibility);
    } else {
      descEl.style.maxHeight = 'none';
      readMoreBtn.textContent = 'Vis mindre';
      readMoreBtn.setAttribute('aria-expanded', 'true');
      readMoreBtn.style.display = 'block';
    }
  });
}

function cleanHTML(str) {
  if (!str) return '';
  const parsed = new DOMParser().parseFromString(String(str), 'text/html');
  return parsed.body.textContent || '';
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(dateString) {
  try {
    const d = new Date(dateString);
    if (isNaN(d.getTime())) return '';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${day}.${month}.${d.getFullYear()}`;
  } catch (e) {
    return '';
  }
}

function parseDuration(dur) {
  if (typeof dur === 'number') return `${Math.max(1, Math.floor(dur / 60))} min`;
  if (typeof dur !== 'string' || !dur.trim()) return '';

  const value = dur.trim();
  const timeParts = value.split(':').map(Number);
  if (timeParts.length > 1 && timeParts.every(Number.isFinite)) {
    const totalSeconds = timeParts.reduce((total, part) => total * 60 + part, 0);
    return `${Math.max(1, Math.floor(totalSeconds / 60))} min`;
  }

  const minuteMatch = value.match(/^(\d+(?:\.\d+)?)\s*(?:min|mins|minutes?)$/i);
  if (minuteMatch) return `${Math.max(1, Math.round(Number(minuteMatch[1])))} min`;

  const secondMatch = value.match(/^(\d+(?:\.\d+)?)\s*(?:sec|secs|seconds?)$/i);
  if (secondMatch) return `${Math.max(1, Math.floor(Number(secondMatch[1]) / 60))} min`;

  return `${value} min`;
}
