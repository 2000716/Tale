import { state, globalAudio } from "./state.js";

function hasLoadedAudio() {
  const miniBar = document.getElementById("audio-player-bar");
  const hasSrc = Boolean(globalAudio?.src || globalAudio?.currentSrc || state.selectedItem?.audioUrl);
  const isVisibleBar = miniBar && !miniBar.classList.contains("hidden");
  return Boolean(hasSrc && isVisibleBar);
}

export function updateBottomNavVisibility() {
  const topBar = document.querySelector(".top-bar");
  const pillDock = document.getElementById("tale-pill-dock");
  const bottomNav = document.getElementById("bottom-nav") || document.querySelector(".bottom-bar");
  const detailsPage = document.getElementById("details-page");
  const fullPlayer = document.getElementById("fullscreen-player");

  const isDetailsActive = detailsPage?.classList.contains("active");
  const isFullPlayerActive = fullPlayer?.classList.contains("active");
  const isOverlayActive = isDetailsActive || isFullPlayerActive;

  if (topBar) topBar.style.display = isOverlayActive ? "none" : "flex";

  if (pillDock) {
    pillDock.classList.toggle("is-hidden", isOverlayActive);
    pillDock.setAttribute("aria-hidden", String(isOverlayActive));
    pillDock.inert = isOverlayActive;
  }

  if (bottomNav) {
    bottomNav.classList.toggle("is-hidden", isOverlayActive);
    bottomNav.setAttribute("aria-hidden", String(isOverlayActive));
    bottomNav.inert = isOverlayActive;
  }
}

export function rememberPlayerReturnPage() {
  const activePage = document.querySelector(".page.active")?.id || localStorage.getItem("lastActivePage") || "home";
  if (activePage && !["fullscreen-player", "details-page"].includes(activePage)) {
    localStorage.setItem("lastPlayerReturnPage", activePage);
  }
  return activePage;
}

export function showView(viewId) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById(viewId)?.classList.add("active");
  updateBottomNavVisibility();
}

export function updateUrlHash(pageOrView, { replace = false, returnRoute } = {}) {
  const isPage = document.getElementById(pageOrView)?.classList.contains("page");
  const activePage = document.querySelector(".page.active")?.id;
  const pageId = isPage
    ? pageOrView
    : activePage || history.state?.pageId || localStorage.getItem("lastActivePage") || "home";
  const routeState = { route: pageOrView, pageId };
  if (returnRoute) routeState.returnRoute = returnRoute;

  if (history.pushState) {
    const method = replace ? "replaceState" : "pushState";
    history[method](routeState, "", `#${pageOrView}`);
  } else {
    location.hash = `#${pageOrView}`;
  }

  if (isPage) localStorage.setItem("lastActivePage", pageOrView);
}

function activatePage(pageId) {
  const targetPage = document.getElementById(pageId);
  const safePageId = targetPage?.classList.contains("page") ? pageId : "home";

  document.querySelectorAll(".page").forEach(page => page.classList.toggle("active", page.id === safePageId));
  document.querySelectorAll(".nav-btn, .tale-nav-btn").forEach(button => {
    const target = button.dataset.page || button.dataset.target;
    const isMatch = target === safePageId;
    button.classList.toggle("active", isMatch);
    if (isMatch) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });
  localStorage.setItem("lastActivePage", safePageId);
}

export function switchPage(pageId, { replaceHistory = false } = {}) {
  const targetEl = document.getElementById(pageId);
  if (!targetEl) pageId = "home";

  activatePage(pageId);
  if (replaceHistory || window.location.hash !== `#${pageId}` || history.state?.route !== pageId) {
    updateUrlHash(pageId, { replace: replaceHistory });
  }
  updateBottomNavVisibility();
}

export function initFloatingPillDock({ onOpenPlayer, onTogglePlay } = {}) {
  const dock = document.getElementById("tale-pill-dock");
  const miniBar = document.getElementById("audio-player-bar");
  const miniTrigger = document.getElementById("open-full-player");
  const miniPlayBtn = document.getElementById("mini-play-btn");

  if (!dock || dock.dataset.pillInitialized) return;
  dock.dataset.pillInitialized = "true";

  // Sporer om brukeren manuelt har trykket på den aktive kategorien for å folde ut menyen midlertidig
  let manuallyExpanded = false;
  let lastScrollY = window.scrollY;

  const expandDock = () => {
    manuallyExpanded = true;
    dock.classList.remove("is-merged");
  };

  const syncScrollState = () => {
    const currentY = window.scrollY;

    // Gå helt tilbake til normal når brukeren er helt på toppen
    if (currentY <= 4) {
      manuallyExpanded = false;
      dock.classList.remove("is-merged");
      lastScrollY = currentY;
      return;
    }

    // Hvis brukeren fortsetter å scrolle nedover etter å ha foldet ut, slå sammen igjen
    if (currentY > lastScrollY + 8) {
      manuallyExpanded = false;
    }

    if (!manuallyExpanded && currentY > 12 && hasLoadedAudio()) {
      dock.classList.add("is-merged");
    } else if (!hasLoadedAudio()) {
      dock.classList.remove("is-merged");
    }

    lastScrollY = currentY;
  };

  window.addEventListener("scroll", syncScrollState, { passive: true });

  if (miniBar) {
    const observer = new MutationObserver(() => {
      if (window.scrollY <= 4 || !hasLoadedAudio()) {
        dock.classList.remove("is-merged");
      }
    });
    observer.observe(miniBar, { attributes: true, attributeFilter: ["class"] });
  }

  document.querySelectorAll(".nav-btn, .tale-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wasAlreadyActive = btn.classList.contains("active");
      const isMerged = dock.classList.contains("is-merged");
      const targetPage = btn.dataset.page || btn.dataset.target;

      if (wasAlreadyActive && isMerged) {
        expandDock();
        return;
      }

      if (targetPage) {
        manuallyExpanded = false;
        dock.classList.remove("is-merged");
        switchPage(targetPage);
      }
    });
  });

  const handleOpenPlayer = (e) => {
    if (e.target.closest("#mini-play-btn")) return;
    if (hasLoadedAudio() && typeof onOpenPlayer === "function") {
      onOpenPlayer();
    }
  };

  miniTrigger?.addEventListener("click", handleOpenPlayer);
  miniTrigger?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleOpenPlayer(e);
    }
  });

  miniPlayBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (typeof onTogglePlay === "function") {
      onTogglePlay();
    }
  });
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildCoverMarkup(src, title) {
  if (src && src.trim() !== '') {
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(title)}" class="book-cover-img" loading="lazy">`;
  }
  const cleanTitle = title ? title.trim() : "Tale";
  return `
    <div class="generated-cover">
      <span>${escapeHtml(cleanTitle)}</span>
    </div>
  `;
}

export function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function updatePlayIcons(isPlaying) {
  const iconClass = isPlaying ? "fa-solid fa-pause" : "fa-solid fa-play";
  const miniPlayBtn = document.getElementById("mini-play-btn");
  const fullPlayBtn = document.getElementById("full-play-btn");
  if (miniPlayBtn) miniPlayBtn.innerHTML = `<i class="${iconClass}"></i>`;
  if (fullPlayBtn) fullPlayBtn.innerHTML = `<i class="${iconClass}"></i>`;
}

window.toggleReadMore = function() {
  const box = document.getElementById('descBox');
  const btn = document.getElementById('readMoreBtn');
  if (!box || !btn) return;
  box.classList.toggle('expanded');
  btn.textContent = box.classList.contains('expanded') ? 'Se mindre' : 'Se mer';
};

window.addEventListener("popstate", event => {
  const fullPlayer = document.getElementById("fullscreen-player");
  const detailsPage = document.getElementById("details-page");
  const route = event.state?.route || window.location.hash.slice(1);
  const pageFromRoute = document.getElementById(route)?.classList.contains("page") ? route : null;
  const pageId = pageFromRoute || event.state?.pageId || localStorage.getItem("lastActivePage") || "home";
  const isDetailsRoute = route === "details-page";
  const isPlayerRoute = route === "fullscreen-player";

  activatePage(pageId);
  if (detailsPage) detailsPage.classList.toggle("active", isDetailsRoute || (isPlayerRoute && event.state?.returnRoute === "details-page"));
  if (fullPlayer) {
    fullPlayer.classList.toggle("active", isPlayerRoute);
    fullPlayer.classList.remove("is-dragging");
    if (!isPlayerRoute) fullPlayer.style.removeProperty("--y-offset");
  }
  updateBottomNavVisibility();
});
