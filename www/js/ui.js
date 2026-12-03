import { state } from "./state.js";
import { FEATURES } from "./features.js";

let dockScrollInitialized = false;
let manuallyExpanded = false;
let previousScrollY = window.scrollY;

export function updateBottomNavVisibility() {
  const topBar = document.querySelector(".top-bar");
  const bottomNav = document.getElementById("bottom-dock") || document.querySelector(".bottom-bar");
  const fullPlayer = document.getElementById("fullscreen-player");
  const detailsPage = document.getElementById("details-page");

  const isFullPlayerActive = fullPlayer?.classList.contains("active");
  const isDetailsActive = detailsPage?.classList.contains("active");

  if (topBar) {
    const isTopBarHidden = isFullPlayerActive || isDetailsActive;
    topBar.classList.toggle("is-hidden", isTopBarHidden);
    topBar.setAttribute("aria-hidden", String(isTopBarHidden));
    topBar.inert = isTopBarHidden;
  }

  if (bottomNav) {
    bottomNav.classList.toggle("is-hidden", isFullPlayerActive);
    bottomNav.classList.toggle("is-details-active", !isFullPlayerActive && isDetailsActive);
    bottomNav.setAttribute("aria-hidden", String(isFullPlayerActive));
    bottomNav.inert = isFullPlayerActive;
  }
  const miniPlayer = document.getElementById("audio-player-bar");
  if (miniPlayer) miniPlayer.inert = isFullPlayerActive;
  updateDockScrollState();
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
  const safePageId = targetPage?.classList.contains("page") &&
    (FEATURES.audiobooks || pageId !== "audiobooks") ? pageId : "home";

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
  updatePageContext(safePageId);
}

function updatePageContext(pageId) {
  const context = document.getElementById("topbar-context");
  if (!context) return;

  const labels = {
    podcasts: "Podkaster",
    radio: "Radio",
    account: "Mitt bibliotek"
  };
  const page = document.getElementById(pageId);
  const pageTitle = page?.querySelector(".page-intro h1")?.textContent?.trim();
  const label = labels[pageId] || (pageId === "home" ? "" : pageTitle || "");

  context.textContent = label ? `| ${label}` : "";
  context.hidden = !label;
}

function updateDockScrollState() {
  const dock = document.getElementById("bottom-dock");
  if (!dock) return;

  const hasLoadedAudio = Boolean(state.selectedItem?.audioUrl);
  const scrollY = window.scrollY;
  if (!hasLoadedAudio || scrollY < 10) {
    manuallyExpanded = false;
    dock.classList.remove("is-compact");
  } else if (scrollY > previousScrollY) {
    manuallyExpanded = false;
    if (scrollY > 40) dock.classList.add("is-compact");
  } else if (!manuallyExpanded && scrollY > 40) {
    dock.classList.add("is-compact");
  }
  previousScrollY = scrollY;
}

export function expandBottomDock() {
  manuallyExpanded = true;
  document.getElementById("bottom-dock")?.classList.remove("is-compact");
}

export function setupBottomDockScroll() {
  if (dockScrollInitialized) return;
  dockScrollInitialized = true;
  window.addEventListener("scroll", updateDockScrollState, { passive: true });
  updateDockScrollState();
}

export function switchPage(pageId, { replaceHistory = false } = {}) {
  const targetEl = document.getElementById(pageId);
  if (!targetEl || (!FEATURES.audiobooks && pageId === "audiobooks")) pageId = "home";

  const detailsPage = document.getElementById("details-page");
  if (detailsPage?.classList.contains("active")) {
    detailsPage.classList.remove("active");
    detailsPage.style.removeProperty("--details-y-offset");
    detailsPage.style.transition = "";
  }

  activatePage(pageId);
  if (replaceHistory || window.location.hash !== `#${pageId}` || history.state?.route !== pageId) {
    updateUrlHash(pageId, { replace: replaceHistory });
  }
  updateBottomNavVisibility();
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
  const imageUrl = String(src || "").trim();
  if (imageUrl) {
    return `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(title)}" class="book-cover-img" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 160 160%27%3E%3Crect width=%27160%27 height=%27160%27 fill=%27%23070b1e%27/%3E%3C/svg%3E'">`;
  }
  const cleanTitle = title ? String(title).trim() : "Tale";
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
  if (miniPlayBtn) {
    miniPlayBtn.innerHTML = `<i class="${iconClass}"></i>`;
    miniPlayBtn.setAttribute("aria-label", isPlaying ? "Pause" : "Spill av");
  }
  if (fullPlayBtn) {
    fullPlayBtn.innerHTML = `<i class="${iconClass}"></i>`;
    fullPlayBtn.setAttribute("aria-label", isPlaying ? "Pause" : "Spill av");
  }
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
  if (!isPlayerRoute) expandBottomDock();
});
