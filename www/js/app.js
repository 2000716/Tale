import { db } from "./firebase-config.js";
import { state, globalAudio } from "./state.js";
import { showView, switchPage, buildCoverMarkup, setupBottomDockScroll, expandBottomDock } from "./ui.js";
import { FEATURES } from "./features.js";
import { initAuth, setAuthMode, handleLogout } from "./auth.js";
import { openDetailsView, openFullscreenPlayer, closeFullscreenPlayer, togglePlay, setupAudioListeners, playSpecificEpisode, skipTime, isPlayableAudioUrl, getAudioUrl } from "./player.js";
import { loadUserFavorites, removeUserFavorite } from "./details.js";
import { fetchPodcastFeed } from "./podcast-feed.js";
import { fetchApplePodcastEpisodes, searchApplePodcasts } from "./apple-podcasts.js";
import { collection, query, orderBy, onSnapshot, getDocs, doc } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// Karusell-tilstand
let currentSlideIndex = 0;
let sectionsUnsubscribe = null;
let accountFavorites = [];
let adventCalendarPublished = false;
let adventPodcasts = [];
let adventRefreshTimer = null;
const NEW_EPISODE_DAYS = 14;
const NEW_EPISODE_BADGE_DAYS = 3;
const AUTOMATIC_PODCAST_SOURCES = [
  {
    title: "Norske barnepodkaster",
    country: "no",
    includeInNewEpisodes: true,
    url: "https://itunes.apple.com/no/rss/toppodcasts/genre=1305/limit=25/json"
  },
  {
    title: "Norske podkaster",
    country: "no",
    includeInNewEpisodes: true,
    url: "https://itunes.apple.com/no/rss/toppodcasts/limit=25/json"
  },
  {
    title: "Engelske podkaster",
    country: "gb",
    includeInNewEpisodes: false,
    url: "https://itunes.apple.com/gb/rss/toppodcasts/limit=25/json"
  }
];
let automaticPodcastCategories = [];
let latestSectionsList = [];

// Hjelpefunksjon for å kalle avspilling direkte med enkle parametere
function playAudioTrack(audioUrl, title, sub, cover, currentTime = 0, isRadio = false) {
  if (!isPlayableAudioUrl(audioUrl)) {
    console.warn("Ignorerer ugyldig audio-URL:", audioUrl);
    return;
  }

  playSpecificEpisode({
    audioUrl: audioUrl,
    title: title,
    sub: sub,
    cover: cover,
    currentTime: currentTime,
    type: isRadio ? "radio" : undefined,
    isRadio
  });
}

function escapeAttr(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

document.addEventListener("DOMContentLoaded", () => {
  const audiobooksPage = document.getElementById("audiobooks");
  if (audiobooksPage) audiobooksPage.hidden = !FEATURES.audiobooks;
  setupBottomDockScroll();
  initAuth();
  setupAudioListeners();
  loadWeeklyPodcasts();
  loadAutomaticPodcastCatalog();
  listenForAdventCalendar();
  renderAdventCalendar();
  scheduleAdventRefresh();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      renderAdventCalendar();
      scheduleAdventRefresh();
    }
  });
  setupEventListeners();
  initHeroCarousel();
  setupTouchGuards(); // Sikrer at pinch-zoom og dobbelttrykk-zoom er deaktivert
});

// ==========================================
// TOUCH & ZOOM GUARDS (Kun pinch-zoom blokkeres; normal tap og swipe skal føles som native apps)
// ==========================================
function setupTouchGuards() {
  document.addEventListener("touchmove", (e) => {
    const isInteractiveElement = e.target.closest("button, input, textarea, a, select, label, [contenteditable='true']");

    if (e.touches.length > 1 && !isInteractiveElement) {
      e.preventDefault();
    }
  }, { passive: false });
}

// ==========================================
// KARUSELL FUNKSJONALITET (KUN MANUELL BLADNING)
// ==========================================
function initHeroCarousel() {
  const slides = document.querySelectorAll("#hero-banner-carousel .carousel-slide");
  const dots = document.querySelectorAll("#carousel-dots .dot");
  const wrapper = document.getElementById("hero-banner-wrapper");
  
  if (slides.length <= 1) return;

  const showSlide = (index) => {
    if (index < 0) index = slides.length - 1;
    if (index >= slides.length) index = 0;

    slides.forEach((slide, i) => {
      slide.classList.toggle("active", i === index);
      slide.style.transition = "transform 0.38s ease, opacity 0.38s ease";
    });
    dots.forEach((dot, i) => {
      dot.classList.toggle("active", i === index);
      dot.setAttribute("aria-label", `Vis banner ${i + 1} av ${slides.length}`);
    });

    currentSlideIndex = index;
  };

  dots.forEach((dot, index) => {
    dot.addEventListener("click", (e) => {
      e.stopPropagation();
      showSlide(index);
    });
  });

  if (wrapper) {
    let touchStartX = 0;
    let touchEndX = 0;

    wrapper.addEventListener("touchstart", (e) => {
      touchStartX = e.changedTouches[0].screenX;
    }, { passive: true });

    wrapper.addEventListener("touchend", (e) => {
      touchEndX = e.changedTouches[0].screenX;
      handleSwipe();
    }, { passive: true });

    const handleSwipe = () => {
      const swipeThreshold = 58;
      if (touchEndX < touchStartX - swipeThreshold) {
        showSlide(currentSlideIndex + 1);
      } else if (touchEndX > touchStartX + swipeThreshold) {
        showSlide(currentSlideIndex - 1);
      }
    };
  }

  showSlide(currentSlideIndex);
}

// ==========================================
// 1. LASTE BANNERE (Hero Banners / Storytel-stil)
// ==========================================
export async function loadWeeklyPodcasts() {
  let weeklyPodcasts = [];
  const cachedWeekly = localStorage.getItem("tale_weekly_podcasts_v4");

  if (cachedWeekly) {
    try {
      const cachedData = JSON.parse(cachedWeekly);
      if (cachedData.expiresAt > Date.now()) weeklyPodcasts = cachedData.items || [];
    } catch (e) {
      localStorage.removeItem("tale_weekly_podcasts_v3");
    }
  }

  renderHeroBanners(weeklyPodcasts);

  if (weeklyPodcasts.length === 0) {
    try {
        const response = await fetch("https://itunes.apple.com/no/rss/toppodcasts/limit=5/json");
      if (!response.ok) throw new Error(`Apple Podcasts svarte med ${response.status}`);
      const data = await response.json();
        weeklyPodcasts = (data.feed?.entry || []).map((podcast, index) => ({
          id: `weekly_podcast_${podcast.id?.attributes?.['im:id'] || index}`,
          appleId: podcast.id?.attributes?.['im:id'] || "",
          title: podcast['im:name']?.label || "Ukens podkast",
          subtitle: podcast['im:artist']?.label || "Populær podkast",
          description: "En av ukens mest populære podkaster i Norge.",
          imageUrl: ([...(podcast['im:image'] || [])].pop()?.label || "").replace(/\/\d+x\d+bb\./, "/600x600bb."),
          appleUrl: podcast.link?.attributes?.href || "",
          badge: "Anbefalt denne uken!",
          rank: index + 1
      }));

      // Vis Apple-topplisten før eventuell metadataoppdatering.
      renderHeroBanners(weeklyPodcasts);

      localStorage.setItem("tale_weekly_podcasts_v4", JSON.stringify({
        expiresAt: Date.now() + (6 * 60 * 60 * 1000),
        items: weeklyPodcasts
      }));
      renderHeroBanners(weeklyPodcasts);
    } catch (err) {
      console.warn("Kunne ikke hente ukens populære podkaster:", err);
    }
  }
}

function renderHeroBanners(weeklyPodcasts = []) {
  const weeklyBanners = weeklyPodcasts.map(podcast => ({
    ...podcast,
    targetPage: "home",
    type: "carousel"
  }));
  const homeBanners = weeklyBanners;
  const heroWrapper = document.getElementById("hero-banner-wrapper");
  const carouselContainer = document.getElementById("hero-banner-carousel");
  const dotsContainer = document.getElementById("carousel-dots");

  if (heroWrapper && carouselContainer && dotsContainer) {
    if (homeBanners.length > 0) {
      let slidesHTML = "";
      let dotsHTML = "";

      homeBanners.forEach((banner, idx) => {
        const isActive = idx === 0 ? "active" : "";
        const badge = `<span class="slide-badge">${escapeAttr(banner.badge || "Anbefalt denne uken!")}</span>`;
        const imgUrl = banner.imageUrl || banner.coverUrl || banner.cover || '';

        slidesHTML += `
          <div class="carousel-slide ${isActive}" 
            data-id="${escapeAttr(banner.id || '')}"
               data-audio="${escapeAttr(banner.audioUrl || '')}" 
               data-title="${escapeAttr(banner.title || '')}" 
               data-sub="${escapeAttr(banner.subtitle || '')}" 
               data-cover="${escapeAttr(imgUrl)}"
               data-apple-id="${escapeAttr(banner.appleId || '')}"
               data-apple-url="${escapeAttr(banner.appleUrl || '')}">
            <img src="${escapeAttr(imgUrl)}" alt="${escapeAttr(banner.title || 'Banner')}">
            <div class="slide-overlay">
              ${badge}
              <h3>${escapeAttr(banner.title || '')}</h3>
              ${banner.subtitle ? `<p>${escapeAttr(banner.subtitle)}</p>` : ''}
            </div>
          </div>
        `;

          dotsHTML += `<span class="dot ${isActive}" data-index="${idx}" aria-label="Vis banner ${idx + 1} av ${homeBanners.length}"></span>`;
      });

      carouselContainer.innerHTML = slidesHTML;
      dotsContainer.innerHTML = dotsHTML;

      const existingNav = heroWrapper.querySelector(".carousel-nav");
      if (existingNav) existingNav.remove();

      heroWrapper.style.display = "block";
      initHeroCarousel();
    } else {
      heroWrapper.style.display = "none";
    }
  }

}

function getAdventOpenedThrough(now = new Date()) {
  if (now.getMonth() !== 11) return 24;
  return Math.min(24, Math.max(0, now.getDate() - (now.getHours() < 6 ? 1 : 0)));
}

function renderAdventCalendar() {
  const calendar = document.getElementById("advent-calendar");
  const grid = document.getElementById("advent-calendar-grid");
  const status = document.getElementById("advent-calendar-status");
  if (!calendar || !grid || !status) return;
  calendar.hidden = !adventCalendarPublished;
  if (!adventCalendarPublished) return;

  const now = new Date();
  const openedThrough = getAdventOpenedThrough(now);
  const doors = Array.from({ length: 24 }, (_, index) => {
    const day = index + 1;
    const podcast = adventPodcasts[index];
    const isOpen = day <= openedThrough;
    const cover = podcast && (podcast.coverUrl || podcast.cover || podcast.image || "");
    const title = podcast ? dataTitle(podcast) : "";
    const label = !isOpen
      ? `Luke ${day}, åpner ${day}. desember klokken 06.00`
      : podcast
        ? `Åpne luke ${day}: ${title}`
        : `Luke ${day}, ingen podkast er valgt ennå`;
    const coverContent = isOpen && podcast
      ? cover
        ? `<img class="book-cover-img" src="${escapeAttr(cover)}" alt="${escapeAttr(title)}" loading="lazy">`
        : `<div class="generated-cover"><span>${escapeAttr(title)}</span></div>`
      : `<span class="advent-door-number">${day}</span>`;
    const coverClasses = [
      "book-cover",
      "advent-calendar-cover",
      isOpen && podcast ? "is-open" : ""
    ].filter(Boolean).join(" ");
    const cardTitle = isOpen && podcast ? title : `Luke ${day}`;
    const cardSubtitle = isOpen && podcast
      ? podcast.sub || podcast.author || podcast.subtitle || "Utvalgt podkast"
      : isOpen
        ? "Podkast ikke valgt"
        : "Åpner kl. 06.00";

    return `<button class="book-card advent-calendar-card${isOpen && podcast ? " is-open" : ""}" type="button" aria-label="${escapeAttr(label)}" data-advent-index="${index}"${!isOpen || !podcast ? " disabled" : ""}>
      <div class="${coverClasses}">${coverContent}</div>
      <span class="book-title">${escapeAttr(cardTitle)}</span>
      <span class="book-author">${escapeAttr(cardSubtitle)}</span>
    </button>`;
  });

  grid.innerHTML = doors.join("");

  if (now.getMonth() === 11 && now.getDate() <= 24 && openedThrough < 24) {
    status.textContent = now.getHours() < 6
      ? `Dagens luke åpner kl. 06.00. ${adventPodcasts.length} av 24 podkaster er valgt.`
      : `Neste luke åpner i morgen kl. 06.00. ${adventPodcasts.length} av 24 podkaster er valgt.`;
  } else if (openedThrough === 24) {
    status.textContent = `Alle lukene er åpnet. ${adventPodcasts.length} av 24 podkaster er valgt.`;
  } else {
    status.textContent = `Første luke åpner 1. desember kl. 06.00. ${adventPodcasts.length} av 24 podkaster er valgt.`;
  }
}

function listenForAdventCalendar() {
  const calendarRef = doc(db, "settings", "adventCalendar");
  onSnapshot(calendarRef, snapshot => {
    const data = snapshot.data() || {};
    adventCalendarPublished = data.published === true;
    adventPodcasts = Array.isArray(data.podcasts) ? data.podcasts.slice(0, 24) : [];
    renderAdventCalendar();
    scheduleAdventRefresh();
  }, error => {
    console.error("Kunne ikke laste julekalenderen:", error);
    const calendar = document.getElementById("advent-calendar");
    const grid = document.getElementById("advent-calendar-grid");
    const status = document.getElementById("advent-calendar-status");
    if (calendar && grid && status) {
      calendar.hidden = false;
      grid.innerHTML = "";
      status.textContent = "Julekalenderen kunne ikke lastes.";
    }
  });
}

function scheduleAdventRefresh() {
  clearTimeout(adventRefreshTimer);
  const now = new Date();
  if (!adventCalendarPublished || now.getMonth() !== 11) return;

  const nextOpening = new Date(now);
  nextOpening.setHours(6, 0, 0, 0);
  if (nextOpening <= now) nextOpening.setDate(nextOpening.getDate() + 1);
  adventRefreshTimer = setTimeout(() => {
    renderAdventCalendar();
    scheduleAdventRefresh();
  }, nextOpening.getTime() - now.getTime());
}

// ==========================================
// 2. LASTE SEKSJONER & INNHOLD
// ==========================================
export async function loadContentFromFirestore() {
  const pages = FEATURES.audiobooks
    ? ["home", "audiobooks", "podcasts", "radio"]
    : ["home", "podcasts", "radio"];
  try {
    const customPages = (await getDocs(collection(db, "pages"))).docs
      .map(pageDoc => ({ id: pageDoc.id, ...pageDoc.data() }))
      .filter(page => page.visible !== false && page.slug);
    customPages.forEach(page => {
      if (!FEATURES.audiobooks && page.slug === "audiobooks") return;
      if (pages.includes(page.slug)) return;
      pages.push(page.slug);
      createCustomPageChrome(page);
    });
  } catch (error) {
    console.warn("Kunne ikke hente egendefinerte sider:", error);
  }

  const updateCatalogCount = (page, count) => {
    const countEl = document.querySelector(`[data-catalog-toolbar="${page}"] [data-catalog-count]`);
    if (countEl) countEl.textContent = `${count} ${page === "radio" ? "kanaler" : "titler"}`;
  };

  const setupCatalogToolbar = (page, container) => {
    const toolbar = document.querySelector(`[data-catalog-toolbar="${page}"]`);
    const sortSelect = toolbar?.querySelector(".catalog-sort");
    if (!sortSelect || sortSelect.dataset.bound === "true") return;
    sortSelect.dataset.bound = "true";
    sortSelect.addEventListener("change", () => {
      const sections = [...container.querySelectorAll(".dynamic-section")];
      sections.forEach(section => {
        const cards = [...section.querySelectorAll(".book-card, .radio-card-horizontal")];
        cards.sort((left, right) => {
          if (sortSelect.value === "title") {
            return (left.dataset.title || "").localeCompare(right.dataset.title || "", "nb");
          }
          return Number(left.dataset.position || 0) - Number(right.dataset.position || 0);
        }).forEach(card => card.parentElement.appendChild(card));
      });
    });
  };

  const renderSectionsData = (sectionsList) => {
    latestSectionsList = sectionsList;
    pages.forEach(p => {
      const container = document.getElementById(`${p}-sections`);
      if (container) {
        const existingBanners = container.querySelectorAll(".hero-banner-widget");
        container.innerHTML = "";
        existingBanners.forEach(b => container.appendChild(b));
        setupCatalogToolbar(p, container);
      }
    });

    const visibleSections = sectionsList.filter(sec => sec.visible !== false);
    const pageItemCounts = Object.fromEntries(pages.map(page => [page, 0]));

    visibleSections.forEach((sec) => {
      const rawPages = sec.targetPages || sec.pages || sec.page || "home";
      const pagesArray = Array.isArray(rawPages) ? rawPages : [rawPages];

      pagesArray.forEach(pageTarget => {
        if (!FEATURES.audiobooks && (pageTarget === "audiobooks" || sec.type === "audiobook" || sec.type === "audiobooks")) return;
        const targetContainer = document.getElementById(`${pageTarget}-sections`);
        if (!targetContainer) return;

        const visibleItems = (sec.items || []).filter(item =>
          FEATURES.audiobooks || String(item.type || "").toLowerCase() !== "audiobook"
        );
        if (!FEATURES.audiobooks && !visibleItems.length) return;
        pageItemCounts[pageTarget] = (pageItemCounts[pageTarget] || 0) + visibleItems.length;

        const sectionWrapper = document.createElement("div");
        sectionWrapper.className = "dynamic-section";

        let itemsHTML = "";

        if (sec.layout === "radio-list" || sec.layout === "radio-grid-3" || sec.layout === "radio-scroll" || sec.type === "radio-list") {
          const maxItems = Number(sec.maxItems) > 0 ? Number(sec.maxItems) : (sec.items || []).length;
          (sec.items || []).slice(0, maxItems).forEach((item, index) => {
            const title = item.title || 'Radiokanal';
            const sub = item.sub || item.description || 'Direktesending';
            const manualCover = item.coverUrl || item.cover || item.image || '';
            const rawAudioUrl = getAudioUrl(item);
            const audioUrl = isPlayableAudioUrl(rawAudioUrl) ? rawAudioUrl : '';
            const cardId = `radio-card-${sec.id || index}-${index}`;

            itemsHTML += `
              <div class="radio-card-horizontal" 
                   id="${cardId}"
                   data-id="${escapeAttr(item.id || cardId)}"
                   data-position="${index}"
                   data-title="${escapeAttr(title)}" 
                   data-sub="${escapeAttr(sub)}" 
                   data-cover="${escapeAttr(manualCover)}"
                   data-audio="${escapeAttr(audioUrl)}">
                <img src="${escapeAttr(manualCover)}" alt="${escapeAttr(title)}" onerror="this.src='https://via.placeholder.com/60?text=Radio'">
                <div class="radio-card-info">
                  <h4>${escapeAttr(title)}</h4>
                  <p>${escapeAttr(sub)}</p>
                </div>
                <button class="radio-play-btn" data-audio="${escapeAttr(audioUrl)}" data-title="${escapeAttr(title)}" data-cover="${escapeAttr(manualCover)}" aria-label="Spill ${escapeAttr(title)}">
                  <i class="fa-solid fa-play"></i>
                </button>
              </div>
            `;
          });

          const radioLayoutClass = sec.layout === "radio-grid-3"
            ? "radio-channels-grid-3"
            : (sec.layout === "radio-scroll" ? "radio-channels-scroll" : "radio-channels-list");

          sectionWrapper.innerHTML = `
            <div class="radio-channels-header">
              <h3>${escapeAttr(sec.title || 'Kanaler')}</h3>
            </div>
            <div class="${radioLayoutClass}">${itemsHTML}</div>
          `;
        } 
        else if (sec.layout === "featured-banner") {
          const item = visibleItems[0] || {};
          const title = item.title || sec.title || '';
          const sub = item.sub || item.author || '';
          const cover = item.coverUrl || item.cover || '';
          const audioUrl = item.audioUrl || item.audio || '';

          itemsHTML = `
            <div class="featured-banner-card" data-audio="${escapeAttr(audioUrl)}" data-apple-id="${escapeAttr(item.appleId || item.collectionId || '')}" data-apple-url="${escapeAttr(item.appleUrl || item.collectionViewUrl || '')}" data-title="${escapeAttr(title)}" data-sub="${escapeAttr(sub)}" data-cover="${escapeAttr(cover)}">
              <img src="${escapeAttr(cover)}" class="featured-cover" alt="${escapeAttr(title)}">
              <div class="featured-info">
                <span class="featured-tag">UTVALGT</span>
                <h3>${escapeAttr(title)}</h3>
                <p>${escapeAttr(sub)}</p>
                <button class="btn-play-featured"><i class="fa-solid fa-play"></i> Spill nå</button>
              </div>
            </div>
          `;
          sectionWrapper.innerHTML = itemsHTML;
        } 
        else {
          const layoutClassMap = {
            'grid': 'layout-grid-2',
            'grid-2': 'layout-grid-2',
            'grid-3': 'layout-grid-3',
            'grid-4': 'layout-grid-4',
            'horizontal-scroll': 'horizontal-scroll'
          };
          const containerClass = layoutClassMap[sec.layout] || 'horizontal-scroll';
          const sectionItems = visibleItems;
          const maxItems = Number(sec.maxItems) > 0 ? Number(sec.maxItems) : sectionItems.length;

          sectionItems.forEach((item, index) => {
            const title = item.title || 'Innhold';
            const sub = item.sub || item.author || item.publisher || '';
            const manualCover = item.coverUrl || item.cover || item.image || '';
            const rawAudioUrl = getAudioUrl(item);
            const audioUrl = isPlayableAudioUrl(rawAudioUrl) ? rawAudioUrl : '';
            const type = item.type || (pageTarget === 'audiobooks' ? 'audiobook' : 'podcast');
            const cardId = `card-${sec.id || index}-${index}-${pageTarget}`;

            const itemKey = `item_data_${cardId.replace(/[^a-zA-Z0-9]/g, '_')}`;
            const normalizedItem = { ...item, audioUrl };
            window[itemKey] = normalizedItem;

            itemsHTML += `
              <div class="book-card${index >= maxItems ? ' section-item-overflow' : ''}" 
                   id="${cardId}"
                   data-item-key="${itemKey}"
                   data-id="${escapeAttr(item.id || cardId)}"
                   data-position="${index}"
                   data-title="${escapeAttr(title)}" 
                   data-sub="${escapeAttr(sub)}" 
                   data-desc="${escapeAttr(item.desc || item.description || '')}" 
                   data-cover="${escapeAttr(manualCover)}"
                   data-apple-id="${escapeAttr(item.appleId || item.collectionId || '')}"
                   data-apple-url="${escapeAttr(item.appleUrl || item.collectionViewUrl || '')}"
                   data-audio="${escapeAttr(audioUrl)}"
                   data-type="${escapeAttr(type)}">
                <div class="book-cover" id="cover-${cardId}">
                  ${buildCoverMarkup(manualCover, title)}
                </div>
                <div class="book-title">${escapeAttr(title)}</div>
                <div class="book-author">${escapeAttr(sub)}</div>
              </div>
            `;

            if (type === 'podcast' && !manualCover) {
              fetchApplePodcastImageData(normalizedItem, cardId, title);
            }
          });

          sectionWrapper.innerHTML = `
            <div class="section-header">
              <div>
                <h3>${escapeAttr(sec.title || '')}</h3>
                ${sec.subtitle ? `<p>${escapeAttr(sec.subtitle)}</p>` : ''}
              </div>
              ${sectionItems.length > maxItems ? '<button class="section-more-btn" type="button" aria-expanded="false">Se alle</button>' : ''}
            </div>
            <div class="${containerClass}">${itemsHTML}</div>
          `;

          const moreButton = sectionWrapper.querySelector('.section-more-btn');
          if (moreButton) {
            moreButton.addEventListener('click', () => {
              const expanded = moreButton.getAttribute('aria-expanded') === 'true';
              sectionWrapper.querySelectorAll('.section-item-overflow').forEach(item => {
                item.hidden = expanded;
              });
              moreButton.setAttribute('aria-expanded', String(!expanded));
              moreButton.textContent = expanded ? 'Se alle' : 'Vis mindre';
            });
          }
        }

        targetContainer.appendChild(sectionWrapper);
      });
    });

    pages.forEach(page => updateCatalogCount(page, pageItemCounts[page] || 0));

    renderAutomaticPodcastSections();
    renderRadioBanner();
    renderNewEpisodesGallery(sectionsList);
  };

  const cachedSections = localStorage.getItem("app_sections_cache");
  if (cachedSections) {
    try {
      renderSectionsData(JSON.parse(cachedSections));
    } catch (e) {
      console.warn("Kunne ikke lese seksjons-cache:", e);
    }
  }

  if (sectionsUnsubscribe) sectionsUnsubscribe();

  const sectionsQuery = query(collection(db, "sections"), orderBy("order", "asc"));
  sectionsUnsubscribe = onSnapshot(sectionsQuery, (snapshot) => {
    const sectionsData = snapshot.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data()
    }));

    localStorage.setItem("app_sections_cache", JSON.stringify(sectionsData));
    renderSectionsData(sectionsData);
  }, (err) => {
    console.error("Sanntidslasting fra Firestore feilet:", err);
  });
}

async function loadAutomaticPodcastCatalog() {
  const cacheKey = "tale_automatic_podcasts_v2";
  let cachedCategories = [];
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    cachedCategories = cached?.categories || [];
    if (cached?.expiresAt > Date.now()) {
      automaticPodcastCategories = cachedCategories;
      renderAutomaticPodcastSections();
      renderNewEpisodesGallery(latestSectionsList);
      return;
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    const chartResults = await Promise.all(AUTOMATIC_PODCAST_SOURCES.map(async source => {
      try {
        const response = await fetch(source.url);
        if (!response.ok) throw new Error(`Apple Podcasts svarte med ${response.status}`);
        const data = await response.json();
        return { source, entries: data.feed?.entry || [] };
      } catch (error) {
        console.warn(`Kunne ikke hente ${source.title}:`, error);
        return { source, entries: [] };
      }
    }));

    const categories = await Promise.all(chartResults.map(async ({ source, entries }) => {
      const chartItems = entries.map(entry => ({
        appleId: entry.id?.attributes?.["im:id"] || "",
        title: entry["im:name"]?.label || "Podkast",
        artist: entry["im:artist"]?.label || "",
        cover: ([...(entry["im:image"] || [])].pop()?.label || "").replace(/\/\d+x\d+bb\./, "/600x600bb."),
        appleUrl: entry.link?.attributes?.href || "",
        description: entry.summary?.label || ""
      })).filter(item => item.appleId);

      const items = chartItems.map(item => ({
        ...item,
        id: `automatic_${item.appleId}`,
        country: source.country.toUpperCase(),
        sub: item.artist,
        author: item.artist,
        coverUrl: item.cover,
        type: "podcast"
      }));
      return { ...source, items };
    }));

    automaticPodcastCategories = categories;
    if (categories.some(category => category.items.length)) {
      localStorage.setItem(cacheKey, JSON.stringify({
        expiresAt: Date.now() + 6 * 60 * 60 * 1000,
        categories
      }));
    } else {
      automaticPodcastCategories = cachedCategories;
    }
  } catch (error) {
    console.warn("Kunne ikke oppdatere den automatiske podkastkatalogen:", error);
    automaticPodcastCategories = cachedCategories;
  }

  renderAutomaticPodcastSections();
  renderNewEpisodesGallery(latestSectionsList);
}

function renderAutomaticPodcastSections() {
  const container = document.getElementById("podcasts-sections");
  if (!container) return;
  container.querySelectorAll(".automatic-podcast-section").forEach(section => section.remove());

  automaticPodcastCategories.forEach((category, categoryIndex) => {
    if (!category.items?.length) return;
    const section = document.createElement("div");
    section.className = "dynamic-section automatic-podcast-section";
    const itemMarkup = category.items.map((item, index) => {
      const itemKey = `automatic_podcast_${categoryIndex}_${index}`;
      window[itemKey] = item;
      return `<div class="book-card" data-item-key="${itemKey}" data-title="${escapeAttr(item.title)}" data-apple-id="${escapeAttr(item.appleId)}" data-type="podcast">
        <div class="book-cover">${buildCoverMarkup(item.cover, item.title)}</div>
        <div class="book-title">${escapeAttr(item.title)}</div>
        <div class="book-author">${escapeAttr(item.sub)}</div>
      </div>`;
    }).join("");
    section.innerHTML = `<div class="section-header"><div><h3>${escapeAttr(category.title)}</h3></div></div><div class="horizontal-scroll">${itemMarkup}</div>`;
    container.appendChild(section);
  });
}

function isNewEpisode(pubDate, maxAgeDays = NEW_EPISODE_DAYS) {
  const timestamp = Date.parse(pubDate || '');
  if (!Number.isFinite(timestamp)) return false;
  const age = Date.now() - timestamp;
  return age >= 0 && age <= maxAgeDays * 24 * 60 * 60 * 1000;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function renderNewEpisodesGallery(sectionsList) {
  const section = document.getElementById('new-episodes-section');
  const container = document.getElementById('new-episodes-container');
  if (!section || !container) return;

  const podcastItems = sectionsList
    .filter(sectionData => sectionData.visible !== false)
    .flatMap(sectionData => sectionData.items || [])
    .filter(item => (item.type || 'podcast') === 'podcast');
  automaticPodcastCategories
    .filter(category => category.includeInNewEpisodes)
    .forEach(category => podcastItems.push(...(category.items || [])));
  const podcasts = [...new Map(podcastItems.map(item => [
    item.appleId || item.collectionId || item.appleUrl || `${item.title}|${item.sub || item.author || ""}`,
    item
  ])).values()];

  if (!podcasts.length) {
    section.hidden = true;
    return;
  }

  const results = await mapWithConcurrency(podcasts, 3, async (podcast) => {
    let feedItems = [];
    try {
      const data = await fetchApplePodcastEpisodes(podcast);
      feedItems = data.items;
    } catch (error) {
      console.warn('Kunne ikke hente nye podkastepisoder fra Apple Podcasts:', error);
    }

    return feedItems.filter(episode => isNewEpisode(episode.pubDate)).map(episode => ({
      ...episode,
      podcastTitle: dataTitle(podcast),
      podcastSub: podcast.sub || podcast.author || podcast.publisher || '',
      podcastCover: podcast.coverUrl || podcast.cover || podcast.image || ''
    }));
  });

  const episodes = results.flat()
    .sort((left, right) => {
      const leftDate = Date.parse(left.pubDate || '');
      const rightDate = Date.parse(right.pubDate || '');
      return (Number.isFinite(rightDate) ? rightDate : 0) - (Number.isFinite(leftDate) ? leftDate : 0);
    });

  if (!episodes.length) {
    section.hidden = true;
    container.replaceChildren();
    return;
  }

  container.innerHTML = episodes.map((episode, index) => {
    const title = episode.title || 'Ny episode';
    const cover = episode.thumbnail || episode.itunes?.image || episode.enclosure?.thumbnail || episode.podcastCover;
    const audioUrl = episode.enclosure?.link || episode.audioUrl || '';
    const showNewBadge = index === 0 && isNewEpisode(episode.pubDate, NEW_EPISODE_BADGE_DAYS);
    const itemKey = `new_episode_${index}_${Date.now()}`.replace(/[^a-zA-Z0-9_]/g, '_');
    window[itemKey] = {
      id: `new_${encodeURIComponent(episode.podcastTitle)}_${encodeURIComponent(title)}`,
      title,
      sub: episode.podcastTitle,
      author: episode.podcastSub,
      cover,
      coverUrl: cover,
      audioUrl,
      pubDate: episode.pubDate,
      type: 'podcast'
    };
    return `<div class="book-card new-episode-card" data-item-key="${itemKey}" data-title="${escapeAttr(title)}">
      <div class="book-cover new-episode-cover">
        ${buildCoverMarkup(cover, title)}
        ${showNewBadge ? '<span class="new-episode-badge" title="Nyeste episode (publisert siste 3 dager)">NY</span>' : ''}
      </div>
      <div class="book-title">${escapeAttr(title)}</div>
      <div class="book-author">${escapeAttr(episode.podcastTitle)}</div>
    </div>`;
  }).join('');
  section.hidden = false;
}

function createCustomPageChrome(page) {
  const safeSlug = String(page.slug).replace(/[^a-z0-9-]/gi, "").toLowerCase();
  if (!safeSlug || document.getElementById(safeSlug)) return;

  const pageElement = document.createElement("section");
  pageElement.id = safeSlug;
  pageElement.className = "page";
  pageElement.innerHTML = `<div class="page-intro"><span class="page-kicker"><i class="fa-solid ${escapeAttr(page.icon || "fa-layer-group")}"></i> Tale</span><h1>${escapeAttr(page.title || safeSlug)}</h1><p>${escapeAttr(page.subtitle || "Utforsk innhold på Tale.")}</p></div><div id="${safeSlug}-sections" class="dynamic-container"></div>`;
  document.querySelector("main")?.appendChild(pageElement);

  const nav = document.querySelector(".bottom-bar");
  if (nav) {
    const button = document.createElement("button");
    button.className = "nav-btn";
    button.dataset.target = safeSlug;
    button.innerHTML = `<i class="fa-solid ${escapeAttr(page.icon || "fa-layer-group")}"></i><span class="nav-text">${escapeHtml(page.title || safeSlug)}</span>`;
    nav.appendChild(button);
  }
}

async function renderRadioBanner() {
  const radioContainer = document.getElementById("radio-sections");
  if (!radioContainer) return;

  const streamUrl = "https://lyd.nrk.no/icecast/aac/high/s0w7hwn47m/p2";
  const defaultBg = "https://res.cloudinary.com/ocv4zhpk/image/upload/v1788038957/NRK_Nyheter_on-dark_RGB_mwbstr.png";
  const nrkLogo = "https://res.cloudinary.com/ocv4zhpk/image/upload/v1788038957/NRK_Nyheter_on-dark_RGB_mwbstr.png";

  let bannerImage = defaultBg;
  let bannerHeadline = "NRK P2 Nyheter";

  try {
    const data = await fetchPodcastFeed("https://www.nrk.no/toppsaker.rss");
    if (data.items.length > 0) {
      const topItem = data.items[0];
      if (topItem.title) bannerHeadline = topItem.title;

      let fetchedImg = topItem.thumbnail
        || topItem.enclosure?.thumbnail;

      if (!fetchedImg) {
        const contentToSearch = topItem.content || topItem.description || '';
        const imgMatch = contentToSearch.match(/<img[^>]+src=["']([^"']+)["']/i);
        if (imgMatch && imgMatch[1]) {
          fetchedImg = imgMatch[1];
        }
      }
      if (fetchedImg) bannerImage = fetchedImg;
    }
  } catch (err) {
    console.warn("Kunne ikke hente NRK RSS for banner, bruker standardverdi.", err);
  }

  const existingBanner = radioContainer.querySelector(".radio-banner-container");
  if (existingBanner) existingBanner.remove();

  const bannerWrapper = document.createElement("div");
  bannerWrapper.className = "radio-banner-container";
  bannerWrapper.innerHTML = `
    <div class="radio-banner" 
         data-audio="${escapeAttr(streamUrl)}"
         data-title="NRK P2"
         data-sub="Nyheter og samfunn"
         data-cover="${escapeAttr(bannerImage)}"
         role="button"
         tabindex="0">
      <div class="banner-bg" style="background-image: url('${escapeAttr(bannerImage)}');"></div>
      <div class="banner-gradient"></div>
      <img src="${nrkLogo}" alt="NRK Nyheter Logo" class="banner-logo" onerror="this.style.display='none'">
      <div class="banner-overlay-bottom">
        <span class="banner-tag"><i class="fa-solid fa-signal"></i> NRK P2 DIREKTE</span>
        <h3 class="banner-headline">${escapeAttr(bannerHeadline)}</h3>
        <p class="banner-subtext">Trykk for å høre NRK P2 Direkte</p>
      </div>
    </div>
  `;

  radioContainer.prepend(bannerWrapper);
}

function dataTitle(podcast) {
  return podcast.title || podcast.name || podcast.collectionName || "Podkast";
}

async function fetchApplePodcastImageData(podcast, cardId, title) {
  try {
    const data = await fetchApplePodcastEpisodes(podcast);
    const imageUrl = data.feed?.image || data.items?.[0]?.thumbnail || data.items?.[0]?.enclosure?.thumbnail || "";
    if (imageUrl) {
      const cardContainer = document.getElementById(cardId);
      const coverContainer = document.getElementById(`cover-${cardId}`);
      if (coverContainer) coverContainer.innerHTML = buildCoverMarkup(imageUrl, title);
      if (cardContainer) cardContainer.dataset.cover = imageUrl;
      podcast.cover = imageUrl;
      podcast.coverUrl = imageUrl;
    }
  } catch (err) {
    console.warn("Kunne ikke hente podkastbilde fra Apple Podcasts:", title, err);
  }
}

export function setupSearchListener() {
  const searchInput = document.getElementById("global-search-input");
  if (!searchInput || searchInput.dataset.bound === "true") return;
  searchInput.dataset.bound = "true";
  const clearButton = document.getElementById("clear-search-btn");

  searchInput.addEventListener("input", (e) => {
    const queryTerm = e.target.value.trim();
    if (clearButton) clearButton.hidden = e.target.value.length === 0;
    clearTimeout(state.searchTimeout);

    if (queryTerm.length === 0) {
      removeSearchResultsView();
      return;
    }

    state.searchTimeout = setTimeout(() => {
      executeAppSearch(queryTerm);
    }, 400);
  });

  clearButton?.addEventListener("click", () => {
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.focus();
  });
}

async function executeAppSearch(term) {
  let resultsContainer = document.getElementById("search-results-page");

  if (!resultsContainer) {
    resultsContainer = document.createElement("section");
    resultsContainer.id = "search-results-page";
    resultsContainer.className = "page active search-results-overlay";
    document.querySelector("main")?.appendChild(resultsContainer);
  }

  resultsContainer.classList.add("active");
  resultsContainer.innerHTML = `<h2>Søkeresultater for "${escapeAttr(term)}"</h2><div class="dynamic-container"><p class="loading-episodes">Søker i podkaster...</p></div>`;

  document.querySelectorAll("main > section:not(#search-results-page)").forEach(sec => sec.style.display = "none");

  try {
    const podcasts = await searchApplePodcasts(term, { country: "NO", limit: 20 });

    const filteredPodcasts = podcasts.filter(item => {
      const title = (item.collectionName || item.trackName || '').toLowerCase();
      const artist = (item.artistName || '').toLowerCase();
      return !title.includes('radio') && !artist.includes('radio');
    });

    let htmlContent = "";

    if (filteredPodcasts.length === 0) {
      htmlContent = `<p style="padding: 20px; color: #888;">Ingen treff funnet for "${escapeAttr(term)}".</p>`;
    } else {
      let gridHTML = "";

      filteredPodcasts.forEach((podcast, index) => {
        const title = podcast.collectionName || podcast.trackName;
        const sub = podcast.artistName || "Podkast";
        const cover = podcast.artworkUrl600 || podcast.artworkUrl100;
        const cardId = `search-podcast-card-${index}`;
        const itemKey = `apple_search_podcast_${podcast.collectionId}`;
        window[itemKey] = {
          id: String(podcast.collectionId),
          appleId: String(podcast.collectionId),
          appleUrl: podcast.collectionViewUrl || "",
          title,
          sub,
          author: sub,
          cover,
          coverUrl: cover,
          description: podcast.description || "",
          category: podcast.primaryGenreName || "",
          type: "podcast"
        };

        gridHTML += `
          <div class="book-card search-result-item" 
               id="${cardId}"
               data-item-key="${itemKey}"
               data-id="${escapeAttr(podcast.collectionId)}"
               data-apple-id="${escapeAttr(podcast.collectionId)}"
               data-apple-url="${escapeAttr(podcast.collectionViewUrl || '')}"
               data-title="${escapeAttr(title)}" 
               data-sub="${escapeAttr(sub)}" 
               data-desc="${escapeAttr(podcast.description || '')}" 
               data-cover="${escapeAttr(cover)}"
               data-type="podcast"
               data-audio="">
            <div class="book-cover">${buildCoverMarkup(cover, title)}</div>
            <div class="book-title">${escapeAttr(title)}</div>
            <div class="book-author">🎙️ ${escapeAttr(sub)}</div>
          </div>
        `;
      });

      htmlContent = `<div class="horizontal-scroll" style="flex-wrap: wrap; gap: 15px;">${gridHTML}</div>`;
    }

    resultsContainer.innerHTML = `<h2>Søkeresultater for "${escapeAttr(term)}"</h2><div class="dynamic-container">${htmlContent}</div>`;
  } catch (err) {
    console.error("Feil under søk:", err);
    resultsContainer.innerHTML = `<h2>Søk</h2><p style="padding:20px; color:red;">Kunne ikke utføre søk akkurat nå.</p>`;
  }
}

export function removeSearchResultsView() {
  const resultsContainer = document.getElementById("search-results-page");
  if (resultsContainer) resultsContainer.remove();
  document.querySelectorAll("main > section").forEach(sec => sec.style.display = "");
}

function extractCardItemData(card) {
  const itemKey = card.dataset.itemKey;
  if (itemKey && window[itemKey]) {
    return window[itemKey];
  }

  return {
    id: card.dataset.id || card.id,
    title: card.dataset.title || '',
    sub: card.dataset.sub || '',
    subtitle: card.dataset.sub || '',
    publisher: card.dataset.sub || '',
    author: card.dataset.sub || '',
    desc: card.dataset.desc || '',
    description: card.dataset.desc || '',
    appleId: card.dataset.appleId || '',
    collectionId: card.dataset.appleId || '',
    appleUrl: card.dataset.appleUrl || '',
    cover: card.dataset.cover || '',
    coverUrl: card.dataset.cover || '',
    image: card.dataset.cover || '',
    audioUrl: card.dataset.audio || '',
    streamUrl: card.dataset.audio || '',
    type: card.dataset.type || 'podcast'
  };
}

// ==========================================
// EVENTS / LYSNERE
// ==========================================
function setupEventListeners() {
  document.addEventListener("click", async (e) => {
    const adventDoor = e.target.closest("[data-advent-index]");
    if (adventDoor && !adventDoor.disabled) {
      const podcast = adventPodcasts[Number(adventDoor.dataset.adventIndex)];
      if (podcast) openDetailsView(podcast);
      return;
    }

    const favoritesToggle = e.target.closest("#account-favorites-toggle");
    if (favoritesToggle) {
      const section = document.getElementById("account-favorites-section");
      const list = document.getElementById("account-favorites-list");
      if (!section || !list) return;

      section.hidden = !section.hidden;
      favoritesToggle.setAttribute("aria-expanded", String(!section.hidden));
      if (!section.hidden) {
        list.innerHTML = '<p class="account-empty">Henter favoritter...</p>';
        try {
          accountFavorites = await loadUserFavorites();
          if (!FEATURES.audiobooks) {
            accountFavorites = accountFavorites.filter(item => item.type !== "audiobook");
          }
          renderAccountFavorites();
        } catch (error) {
          console.error("Kunne ikke hente favoritter:", error);
          list.innerHTML = '<p class="account-empty">Favorittene kunne ikke lastes.</p>';
        }
      }
      return;
    }

    const favoriteOpen = e.target.closest("[data-favorite-open]");
    if (favoriteOpen) {
      const item = accountFavorites[Number(favoriteOpen.dataset.favoriteOpen)];
      if (item) openDetailsView(item);
      return;
    }

    const favoriteRemove = e.target.closest("[data-favorite-remove]");
    if (favoriteRemove) {
      favoriteRemove.disabled = true;
      try {
        await removeUserFavorite(favoriteRemove.dataset.favoriteRemove);
        accountFavorites = await loadUserFavorites();
        renderAccountFavorites();
      } catch (error) {
        console.error("Kunne ikke fjerne favoritt:", error);
        favoriteRemove.disabled = false;
      }
      return;
    }

    // 0. Karuseller og Hero Banners -> Direktespilling
    const slide = e.target.closest(".carousel-slide, .hero-banner-card, .featured-banner-card");
    if (slide) {
      if (e.target.closest(".carousel-btn")) return;

      const audioUrl = slide.dataset.audio;
      const title = slide.dataset.title || "Tale Highlight";
      const sub = slide.dataset.sub || "";
      const cover = slide.dataset.cover || "";
      const appleId = slide.dataset.appleId || "";

      if (audioUrl) {
        playAudioTrack(audioUrl, title, sub, cover);
      } else if (appleId) {
        openDetailsView({
          id: appleId || slide.dataset.id || title,
          appleId,
          title,
          sub,
          subtitle: sub,
          cover,
          coverUrl: cover,
          appleUrl: slide.dataset.appleUrl || "",
          type: "podcast",
          description: "En av ukens mest populære podkaster i Norge."
        });
      }
      return;
    }

    // 1. Radiokanaler -> Direktespilling
    const radioBtnOrCard = e.target.closest(".radio-play-btn, .radio-card-horizontal, .radio-banner");
    if (radioBtnOrCard) {
      if (e.target.closest(".radio-play-btn")) e.stopPropagation();

      const audioUrl = radioBtnOrCard.dataset.audio;
      const title = radioBtnOrCard.dataset.title || "Direkte Radio";
      const sub = radioBtnOrCard.dataset.sub || "NRK Radio";
      const cover = radioBtnOrCard.dataset.cover || "";

      if (audioUrl) {
        playAudioTrack(audioUrl, title, sub, cover, 0, true);
      }
      return;
    }

    // 2. Fortsett å lytte
    const continueCard = e.target.closest(".continue-card");
    if (continueCard) {
      const item = extractCardItemData(continueCard);
      
      if (item && isPlayableAudioUrl(item.audioUrl)) {
        playAudioTrack(
          item.audioUrl,
          item.title,
          item.sub || item.author || item.publisher || '',
          item.coverUrl || item.cover || '',
          item.currentTime || 0
        );
      } else if (item && (item.appleId || item.id)) {
        openDetailsView(item);
      }
      return;
    }

    // 3. Bok/Podkast-kort
    const card = e.target.closest(".book-card");
    if (card) {
      const item = extractCardItemData(card);

      if (card.classList.contains("new-episode-card") && item && isPlayableAudioUrl(item.audioUrl)) {
        playAudioTrack(
          item.audioUrl,
          item.title,
          item.sub || item.author || item.publisher || '',
          item.coverUrl || item.cover || ''
        );
      } else if (item && (item.type || "podcast") === "podcast") {
        openDetailsView(item);
      } else if (item && isPlayableAudioUrl(item.audioUrl)) {
        playAudioTrack(item.audioUrl, item.title, item.sub || item.author || item.publisher || '', item.coverUrl || item.cover || '');
      } else {
        openDetailsView(item);
      }
      return;
    }

    // Navigasjon
    const loginBtn = e.target.closest("#go-to-login-btn");
    if (loginBtn) {
      setAuthMode(false);
      showView("auth-view");
      return;
    }

    const regBtn = e.target.closest("#go-to-register-btn");
    if (regBtn) {
      setAuthMode(true);
      showView("auth-view");
      return;
    }

    const backBtn = e.target.closest("#auth-back-btn");
    if (backBtn) {
      showView("landing-view");
      return;
    }

    const logoutBtn = e.target.closest("#logout-btn");
    if (logoutBtn) {
      handleLogout();
      return;
    }

    const navBtn = e.target.closest(".nav-btn");
    if (navBtn) {
      removeSearchResultsView();
      expandBottomDock();
      switchPage(navBtn.dataset.target);
      return;
    }

    const accBtn = e.target.closest("#nav-account-btn");
    if (accBtn) {
      switchPage("account");
      return;
    }

    if (e.target.closest("#mini-play-btn")) {
      e.stopPropagation();
      togglePlay();
      return;
    }
    if (e.target.closest("#full-play-btn")) {
      togglePlay();
      return;
    }
    
    if (e.target.closest("#skip-back-btn")) {
      skipTime(-15);
      return;
    }
    if (e.target.closest("#skip-forward-btn")) {
      skipTime(15);
      return;
    }

    if (e.target.closest("#open-full-player")) {
      openFullscreenPlayer();
      return;
    }
    if (e.target.closest("#player-close-btn")) {
      closeFullscreenPlayer();
      return;
    }
  });

}

function renderAccountFavorites() {
  const list = document.getElementById("account-favorites-list");
  const count = document.getElementById("account-favorites-count");
  if (!list) return;

  if (count) count.textContent = `${accountFavorites.length} ${accountFavorites.length === 1 ? "tittel" : "titler"}`;
  if (!accountFavorites.length) {
    list.innerHTML = '<p class="account-empty">Du har ikke lagret noen favoritter ennå.</p>';
    return;
  }

  list.innerHTML = accountFavorites.map((item, index) => `
    <article class="account-favorite-row">
      ${item.cover ? `<img class="account-favorite-cover" src="${escapeAttr(item.cover)}" alt="" loading="lazy">` : '<div class="account-favorite-cover" aria-hidden="true"></div>'}
      <button type="button" class="account-favorite-open" data-favorite-open="${index}">
        <strong>${escapeAttr(item.title || "Uten tittel")}</strong>
        <span>${escapeAttr(item.sub || "Tale")}</span>
      </button>
      <button type="button" class="account-favorite-remove" data-favorite-remove="${escapeAttr(item.favoriteId)}" aria-label="Fjern ${escapeAttr(item.title || "favoritt")}" title="Fjern fra favoritter">
        <i class="fa-solid fa-heart-crack" aria-hidden="true"></i>
      </button>
    </article>
  `).join("");
}
