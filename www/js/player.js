import { state, globalAudio } from "./state.js";
import { buildCoverMarkup, updateUrlHash, updateBottomNavVisibility, formatTime, updatePlayIcons, switchPage, rememberPlayerReturnPage, expandBottomDock } from "./ui.js";
import { saveProgressToFirestore, removeFromFirestoreHistory, updateDetailPlayButtonState } from "./history.js";
import { openDetailsPage } from "./details.js";
import { shareContent } from "./content-actions.js";

const speeds = [1.0, 1.25, 1.5, 1.75, 2.0, 0.8];
const LOCAL_PROGRESS_KEY = "tale_playback_position";

// Henter og husker valgt avspillingshastighet på tvers av sesjoner
let savedSpeed = parseFloat(localStorage.getItem("tale_playback_rate") || "1.0");
let currentSpeedIndex = speeds.indexOf(savedSpeed) !== -1 ? speeds.indexOf(savedSpeed) : 0;

let sleepTimeout = null;
let sleepInterval = null;
let targetTime = null;
let lastProgressSaveAt = 0;
let lastLocalProgressSaveAt = 0;

function hasFiniteDuration() {
  return Number.isFinite(globalAudio.duration) && globalAudio.duration > 0;
}

function isLiveItem(item = state.selectedItem) {
  return Boolean(item?.isRadio || item?.type === "radio" || item?.isLive);
}

function updateSleepDisplay() {
  const sleepLabel = document.getElementById("sleep-label");
  if (!sleepLabel || !targetTime) return;

  const remainingMs = targetTime - Date.now();
  if (remainingMs <= 0) {
    clearSleepTimer();
    return;
  }

  const remainingMins = Math.ceil(remainingMs / 60000);
  sleepLabel.textContent = `${remainingMins}m`;
}

export function clearSleepTimer() {
  if (sleepTimeout) clearTimeout(sleepTimeout);
  if (sleepInterval) clearInterval(sleepInterval);
  sleepTimeout = null;
  sleepInterval = null;
  targetTime = null;

  const sleepLabel = document.getElementById("sleep-label");
  const sleepBtn = document.getElementById("sleep-btn");
  if (sleepLabel) sleepLabel.textContent = "Av";
  if (sleepBtn) sleepBtn.classList.remove("active");
}

function setSleepTimer(minutes) {
  clearSleepTimer();
  if (minutes === 0) return;

  const sleepBtn = document.getElementById("sleep-btn");
  if (sleepBtn) sleepBtn.classList.add("active");

  const durationMs = minutes * 60 * 1000;
  targetTime = Date.now() + durationMs;

  sleepTimeout = setTimeout(() => {
    globalAudio.pause();
    updatePlayIcons(false);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    clearSleepTimer();
  }, durationMs);

  updateSleepDisplay();
  sleepInterval = setInterval(updateSleepDisplay, 1000);
}

export function isPlayableAudioUrl(url) {
  if (!url || typeof url !== "string") return false;
  const cleaned = url.trim();
  if (!cleaned || cleaned === "undefined" || cleaned === "null") return false;

  const looksLikeStream = /^(https?:\/\/|\/|blob:|data:)/i.test(cleaned);
  const path = cleaned.split(/[?#]/, 1)[0];
  const looksLikeFile = /\.(mp3|aac|wav|ogg|m4a|m4b|mp4|webm|flac|opus|m3u8|pls)(?:$|\/)/i.test(path);
  const looksLikeStreamEndpoint = /(?:stream|audio|listen|radio|podcast|play|media|download|file|mp3|aac|m4a|m4b|ogg|wav|webm|flac|opus)/i.test(cleaned);

  return looksLikeStream && (looksLikeFile || looksLikeStreamEndpoint || /^https?:\/\/[^?#]+(?:[?#].*)?$/i.test(cleaned));
}

export function getAudioUrl(item = {}) {
  return item.audioUrl || item.audioURL || item.audio || item.streamUrl || item.streamURL || item.mediaUrl || item.enclosureUrl || item.url || "";
}

// ==========================================
// KØ-SYSTEM ("LEGG TIL I KØ / SPILL NESTE")
// ==========================================
export function addToQueue(epData, { playNext = false } = {}) {
  const audioUrl = getAudioUrl(epData);
  if (!epData || !isPlayableAudioUrl(audioUrl)) return false;
  if (!Array.isArray(state.queue)) state.queue = [];

  const normalized = {
    id: epData.id || epData.title,
    title: epData.title || "Ukjent tittel",
    sub: epData.sub || epData.author || "",
    audioUrl,
    cover: epData.cover || epData.coverUrl || "",
    isRadio: Boolean(epData.isRadio || epData.type === "radio"),
    type: epData.type || (epData.isRadio ? "radio" : "podcast"),
    pubDate: epData.pubDate || ""
  };

  if (playNext) {
    state.queue.unshift(normalized);
  } else {
    state.queue.push(normalized);
  }
  return true;
}

export function playNextInQueue() {
  if (!Array.isArray(state.queue) || state.queue.length === 0) return false;
  const nextEpisode = state.queue.shift();
  playSpecificEpisode(nextEpisode, 0);
  return true;
}

function renderQueueInSheet() {
  const queueContainer = document.getElementById("player-queue-section");
  const playNextBtn = document.getElementById("opt-play-next-btn");
  const queue = Array.isArray(state.queue) ? state.queue : [];

  if (playNextBtn) {
    playNextBtn.style.display = queue.length > 0 ? "flex" : "none";
  }

  if (!queueContainer) return;
  queueContainer.replaceChildren();

  if (queue.length === 0) {
    queueContainer.style.display = "none";
    return;
  }

  queueContainer.style.display = "flex";

  const heading = document.createElement("h4");
  heading.className = "queue-heading";
  heading.textContent = `Neste i køen (${queue.length})`;
  queueContainer.appendChild(heading);

  queue.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "queue-item";

    const textWrap = document.createElement("div");
    textWrap.style.minWidth = "0";
    textWrap.style.flex = "1";

    const titleEl = document.createElement("div");
    titleEl.className = "queue-item-title";
    titleEl.textContent = `${index + 1}. ${item.title}`;

    const subEl = document.createElement("div");
    subEl.className = "queue-item-sub";
    subEl.textContent = item.sub || "I kø";

    textWrap.append(titleEl, subEl);

    const playButton = document.createElement("button");
    playButton.type = "button";
    playButton.className = "queue-item-play";
    playButton.setAttribute("aria-label", `Spill ${item.title} fra køen`);
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-play";
    icon.style.color = "#AEC2F7";
    icon.style.fontSize = "0.85rem";
    playButton.append(textWrap, icon);

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "queue-remove-btn";
    removeButton.setAttribute("aria-label", `Fjern ${item.title} fra køen`);
    removeButton.title = "Fjern fra kø";
    removeButton.innerHTML = '<i class="fa-solid fa-xmark"></i>';

    playButton.onclick = () => {
      state.queue.splice(index, 1);
      document.getElementById("info-sheet-overlay")?.classList.remove("active");
      playSpecificEpisode(item, 0);
    };
    removeButton.onclick = () => {
      state.queue.splice(index, 1);
      renderQueueInSheet();
    };

    row.append(playButton, removeButton);
    queueContainer.appendChild(row);
  });
}

function updateContentPlayButtons() {
  const selected = state.selectedItem;
  const currentSource = globalAudio.currentSrc || globalAudio.src;
  const isPlaying = Boolean(selected) && !globalAudio.paused && !globalAudio.ended;

  document.querySelectorAll(".radio-play-btn, .btn-play-sm, .btn-play-featured").forEach(button => {
    const owner = button.closest("[data-audio]");
    const source = button.dataset.audio || owner?.dataset.audio || "";
    const title = button.dataset.title || owner?.dataset.title || "";
    const matches = isPlaying && ((source && source === currentSource) || (title && title === selected.title));

    button.classList.toggle("is-playing", matches);
    button.setAttribute("aria-label", matches ? `Pause ${title || selected.title}` : `Spill ${title || "innhold"}`);
    const icon = button.querySelector("i");
    if (icon) icon.className = matches ? "fa-solid fa-pause" : "fa-solid fa-play";
  });
}

// Global spoling for både UI-knapper og låseskjerm
export function skipTime(seconds) {
  if (!hasFiniteDuration() || isLiveItem()) return;
  const newTime = globalAudio.currentTime + seconds;
  globalAudio.currentTime = Math.max(0, Math.min(newTime, globalAudio.duration));

  if (state.selectedItem?.title && !isLiveItem(state.selectedItem)) {
    const key = state.selectedItem.id || state.selectedItem.title;
    saveProgressToFirestore(key, state.selectedItem);
  }
}

export function setupExtraPlayerControls() {
  const speedBtn = document.getElementById("speed-btn");
  const speedLabel = document.getElementById("speed-label");
  const sleepBtn = document.getElementById("sleep-btn");
  const sleepModal = document.getElementById("sleep-modal");
  const closeSleepModal = document.getElementById("close-sleep-modal");
  const confirmSleepBtn = document.getElementById("confirm-sleep-btn");
  const sleepWheel = document.getElementById("sleep-wheel");

  const moreOptionsBtn = document.getElementById("more-options-btn");
  const infoSheetOverlay = document.getElementById("info-sheet-overlay");
  const optAboutBtn = document.getElementById("opt-about-btn");
  const optShareBtn = document.getElementById("opt-share-btn");
  const optPlayNextBtn = document.getElementById("opt-play-next-btn");

  const rewindBtn = document.getElementById("skip-back-btn") || document.getElementById("rewind-15-btn");
  const forwardBtn = document.getElementById("skip-forward-btn") || document.getElementById("forward-15-btn");
  if (rewindBtn) rewindBtn.onclick = () => skipTime(-15);
  if (forwardBtn) forwardBtn.onclick = () => skipTime(15);

  // Vis den lagrede hastigheten ved oppstart og sett på element
  const currentSpeed = speeds[currentSpeedIndex];
  globalAudio.playbackRate = currentSpeed;
  if (speedLabel) speedLabel.textContent = `${currentSpeed.toFixed(1)}x`;
  if (speedBtn) speedBtn.classList.toggle("active", currentSpeed !== 1.0);

  if (speedBtn) {
    speedBtn.onclick = () => {
      currentSpeedIndex = (currentSpeedIndex + 1) % speeds.length;
      const newSpeed = speeds[currentSpeedIndex];

      globalAudio.playbackRate = newSpeed;
      localStorage.setItem("tale_playback_rate", newSpeed.toString());

      if (speedLabel) speedLabel.textContent = `${newSpeed.toFixed(1)}x`;
      speedBtn.classList.toggle("active", newSpeed !== 1.0);
    };
  }

  if (sleepBtn && sleepModal) sleepBtn.onclick = () => sleepModal.classList.add("active");
  if (closeSleepModal && sleepModal) closeSleepModal.onclick = () => sleepModal.classList.remove("active");

  if (sleepWheel) {
    const items = sleepWheel.querySelectorAll(".wheel-item");
    items.forEach(item => {
      item.onclick = () => {
        items.forEach(option => option.classList.remove("selected"));
        item.classList.add("selected");
      };
    });

    if (confirmSleepBtn) {
      confirmSleepBtn.onclick = () => {
        const selectedItem = sleepWheel.querySelector(".wheel-item.selected") || items[0];
        const minutes = parseInt(selectedItem?.dataset?.value || "0", 10);
        setSleepTimer(minutes);
        if (sleepModal) sleepModal.classList.remove("active");
      };
    }
  }

  if (moreOptionsBtn && infoSheetOverlay) {
    moreOptionsBtn.onclick = () => {
      const titleElem = document.getElementById("sheet-item-title");
      if (titleElem && state.selectedItem?.title) {
        titleElem.textContent = state.selectedItem.title;
      }
      renderQueueInSheet();
      infoSheetOverlay.classList.add("active");
    };

    infoSheetOverlay.onclick = (e) => {
      if (e.target === infoSheetOverlay) infoSheetOverlay.classList.remove("active");
    };
  }

  if (optAboutBtn) {
    optAboutBtn.onclick = () => {
      if (infoSheetOverlay) infoSheetOverlay.classList.remove("active");
      closeFullscreenPlayer({ restorePreviousPage: false });
      if (state.selectedItem) openDetailsPage(state.selectedItem);
    };
  }

  if (optShareBtn) {
    optShareBtn.onclick = () => {
      if (infoSheetOverlay) infoSheetOverlay.classList.remove("active");
      shareContent(state.selectedItem);
    };
  }

  if (optPlayNextBtn) {
    optPlayNextBtn.onclick = () => {
      if (infoSheetOverlay) infoSheetOverlay.classList.remove("active");
      playNextInQueue();
    };
  }

  const replayModal = document.getElementById("replay-modal");
  const replayYesBtn = document.getElementById("replay-yes-btn");
  const replayNoBtn = document.getElementById("replay-no-btn");
  if (replayYesBtn) {
    replayYesBtn.onclick = () => {
      replayModal?.classList.remove("active");
      globalAudio.loop = false;
      globalAudio.currentTime = 0;
      globalAudio.play().catch(() => updatePlayIcons(false));
    };
  }
  if (replayNoBtn) {
    replayNoBtn.onclick = () => {
      replayModal?.classList.remove("active");
      closeFullscreenPlayer();
      document.getElementById("audio-player-bar")?.classList.add("hidden");
      globalAudio.pause();
      globalAudio.loop = false;
      globalAudio.removeAttribute("src");
      globalAudio.load();
      state.selectedItem = null;
    };
  }
}

export function updateMediaSession(item) {
  if ("mediaSession" in navigator) {
    const coverUrl = item.cover || item.coverUrl || "";

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title || "Innhold",
        artist: item.sub || item.author || "",
        album: item.type === "podcast" ? "Podcast" : (item.type === "audiobook" ? "Lydbok" : "Tale"),
        artwork: coverUrl ? [
          { src: coverUrl, sizes: "96x96" },
          { src: coverUrl, sizes: "192x192" },
          { src: coverUrl, sizes: "512x512" }
        ] : []
      });

      const setActionHandler = (action, handler) => {
        try {
          navigator.mediaSession.setActionHandler(action, handler);
        } catch (error) {
          console.debug(`MediaSession støtter ikke ${action}:`, error);
        }
      };

      setActionHandler("play", () => {
        globalAudio.play().catch(() => updatePlayIcons(false));
      });
      setActionHandler("pause", () => {
        globalAudio.pause();
      });
      setActionHandler("seekbackward", (details) => {
        skipTime(-(details.seekOffset || 15));
      });
      setActionHandler("seekforward", (details) => {
        skipTime(details.seekOffset || 15);
      });
      setActionHandler("seekto", (details) => {
        if (!hasFiniteDuration() || isLiveItem()) return;
        if (details.fastSeek && ("fastSeek" in globalAudio)) {
          globalAudio.fastSeek(details.seekTime);
          return;
        }
        if (details.seekTime !== undefined) {
          globalAudio.currentTime = details.seekTime;
        }
      });
      setActionHandler("stop", () => {
        globalAudio.pause();
        globalAudio.currentTime = 0;
      });
    } catch (e) {
      console.warn("MediaSession feilet:", e);
    }
  }
}

export function openDetailsView(item) {
  openDetailsPage(item);
}

export function playSpecificEpisode(epData, startPosition = 0) {
  const audioUrl = getAudioUrl(epData);
  if (!epData || !audioUrl || !isPlayableAudioUrl(audioUrl)) {
    alert("Ingen gyldig lydkilde funnet for dette elementet.");
    return;
  }

  globalAudio.pause();
  state.selectedItem = {
    id: epData.id || epData.title,
    title: epData.title || "Ukjent tittel",
    sub: epData.sub || epData.author || "",
    audioUrl,
    cover: epData.cover || epData.coverUrl || "",
    isRadio: Boolean(epData.isRadio || epData.type === "radio"),
    type: epData.type || (epData.isRadio ? "radio" : "podcast")
  };
  const savedProgress = readLocalProgress();
  const itemKey = String(state.selectedItem.id || state.selectedItem.title);
  const shouldResume = savedProgress
    && (savedProgress.id === itemKey || savedProgress.audioUrl === audioUrl)
    && Number.isFinite(savedProgress.currentTime);
  const resumePosition = startPosition > 0
    ? startPosition
    : (shouldResume ? savedProgress.currentTime : 0);
  lastProgressSaveAt = Date.now();

  const totalTimeSpan = document.getElementById("total-time");
  const isLive = isLiveItem(state.selectedItem);
  if (totalTimeSpan) {
    totalTimeSpan.textContent = isLive ? "DIREKTE" : "0:00";
  }

  globalAudio.autoplay = false;
  globalAudio.loop = false;
  globalAudio.dataset.retryCount = "0";

  const startPlayback = () => {
    globalAudio.play().then(() => {
      updatePlayIcons(true);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    }).catch(error => {
      console.warn("Avspilling kunne ikke startes:", error);
      updatePlayIcons(false);
    });
  };

  globalAudio.onloadedmetadata = () => {
    globalAudio.playbackRate = speeds[currentSpeedIndex];
    if (resumePosition > 0 && hasFiniteDuration() && !isLive && resumePosition < globalAudio.duration) {
      globalAudio.currentTime = resumePosition;
    }
    if (!isLive) startPlayback();

    if (totalTimeSpan) {
      totalTimeSpan.textContent = isLive ? "DIREKTE" : (hasFiniteDuration() ? formatTime(globalAudio.duration) : "0:00");
    }
  };

  globalAudio.src = state.selectedItem.audioUrl;
  globalAudio.load();
  if (isLive) startPlayback();

  updateMediaSession(state.selectedItem);

  const miniTitle = document.getElementById("mini-player-title");
  const miniSub = document.getElementById("mini-player-sub");
  if (miniTitle) miniTitle.textContent = state.selectedItem.title;
  if (miniSub) miniSub.textContent = state.selectedItem.sub;

  const miniCoverContainer = document.getElementById("mini-cover-container");
  if (miniCoverContainer) {
    miniCoverContainer.innerHTML = buildCoverMarkup(state.selectedItem.cover, state.selectedItem.title);
  }
  document.getElementById("audio-player-bar")?.classList.remove("hidden");
  updateContentPlayButtons();

  const fullTitle = document.getElementById("full-title");
  const fullSub = document.getElementById("full-sub");
  if (fullTitle) fullTitle.textContent = state.selectedItem.title;
  if (fullSub) fullSub.textContent = state.selectedItem.sub;

  const fullCoverContainer = document.getElementById("full-cover-container");
  if (fullCoverContainer) {
    fullCoverContainer.innerHTML = buildCoverMarkup(state.selectedItem.cover, state.selectedItem.title);
  }

  const detailsPage = document.getElementById("details-page");
  const returnRoute = detailsPage?.classList.contains("active") ? "details-page" : undefined;
  detailsPage?.classList.remove("active");
  openFullscreenPlayer({ returnRoute });
}

export function openFullscreenPlayer({ returnRoute } = {}) {
  const fullPlayer = document.getElementById("fullscreen-player");
  if (!fullPlayer) return;

  rememberPlayerReturnPage();
  fullPlayer.style.setProperty("--y-offset", "0px");
  fullPlayer.classList.remove("is-dragging");
  fullPlayer.classList.add("active");

  updateUrlHash("fullscreen-player", { returnRoute });
  updateBottomNavVisibility();
}

export function closeFullscreenPlayer({ restorePreviousPage = true } = {}) {
  const fullPlayer = document.getElementById("fullscreen-player");
  if (!fullPlayer) return;

  const isPlayerRoute = history.state?.route === "fullscreen-player" || window.location.hash === "#fullscreen-player";
  if (restorePreviousPage && isPlayerRoute && history.length > 1) {
    expandBottomDock();
    history.back();
    return;
  }

  fullPlayer.classList.remove("is-dragging");
  fullPlayer.classList.remove("active");
  fullPlayer.style.removeProperty("--y-offset");

  if (isPlayerRoute) {
    const returnPage = history.state?.pageId || localStorage.getItem("lastPlayerReturnPage") || "home";
    updateUrlHash(returnPage, { replace: true });
  }

  if (restorePreviousPage) {
    const returnPage = history.state?.pageId || localStorage.getItem("lastPlayerReturnPage") || localStorage.getItem("lastActivePage") || "home";
    switchPage(returnPage, { replaceHistory: true });
  }

  expandBottomDock();
  updateBottomNavVisibility();
}

// EKSPORTERT FOR Å BRUKES I DRIFT ELLER ANNET UI
export function togglePlay() {
  if (!globalAudio.src) return;
  if (globalAudio.paused) {
    globalAudio.play().catch(() => updatePlayIcons(false));
  } else {
    globalAudio.pause();
  }
  updateContentPlayButtons();
}

function setupDragToDismiss() {
  const fullPlayer = document.getElementById("fullscreen-player");
  if (!fullPlayer || fullPlayer.dataset.dragInitialized) return;
  fullPlayer.dataset.dragInitialized = "true";

  let startY = 0;
  let currentY = 0;
  let dragging = false;

  const onStart = (clientY, target) => {
    if (target.closest("input") || target.closest("button") || target.closest(".close-btn")) return;
    startY = clientY;
    currentY = clientY;
    dragging = true;
    fullPlayer.style.transition = "none";
  };

  const onMove = (clientY) => {
    if (!dragging) return;
    currentY = clientY;
    const deltaY = currentY - startY;

    if (deltaY > 0) {
      fullPlayer.classList.add("is-dragging");
      fullPlayer.style.setProperty("--y-offset", `${deltaY}px`);
    }
  };

  const onEnd = () => {
    if (!dragging) return;
    dragging = false;

    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onEnd);

    const deltaY = currentY - startY;
    fullPlayer.classList.remove("is-dragging");
    fullPlayer.style.transition = "transform 0.3s cubic-bezier(0.2, 0.9, 0.3, 1), opacity 0.25s ease";

    if (deltaY > 100) {
      closeFullscreenPlayer();
    } else {
      fullPlayer.style.setProperty("--y-offset", "0px");
    }

    setTimeout(() => {
      if (fullPlayer) fullPlayer.style.transition = "";
    }, 300);
  };

  const onMouseMove = (e) => onMove(e.clientY);

  fullPlayer.addEventListener("touchstart", (e) => onStart(e.touches[0].clientY, e.target), { passive: true });
  fullPlayer.addEventListener("touchmove", (e) => onMove(e.touches[0].clientY), { passive: true });
  fullPlayer.addEventListener("touchend", onEnd);

  fullPlayer.addEventListener("mousedown", (e) => {
    onStart(e.clientY, e.target);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onEnd);
  });
}

export function setupAudioListeners() {
  const progressBar = document.getElementById("progress-bar");
  const currentTimeSpan = document.getElementById("current-time");
  const totalTimeSpan = document.getElementById("total-time");
  setupDragToDismiss();
  setupExtraPlayerControls();
  globalAudio.autoplay = false;
  globalAudio.loop = false;
  globalAudio.preload = "auto";
  globalAudio.playsInline = true;
  window.addEventListener("beforeunload", saveLocalProgress);

  globalAudio.onplay = () => {
    updatePlayIcons(true);
    updateContentPlayButtons();
    if (isLiveItem()) globalAudio.dataset.retryCount = "0";
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
  };

  globalAudio.onpause = () => {
    saveLocalProgress();
    updatePlayIcons(false);
    updateContentPlayButtons();
    if ("mediaSession" in navigator && !globalAudio.ended) navigator.mediaSession.playbackState = "paused";

    if (globalAudio.ended || !state.selectedItem?.title || isLiveItem(state.selectedItem)) return;

    const key = state.selectedItem.id || state.selectedItem.title;
    saveProgressToFirestore(key, state.selectedItem);
  };

  globalAudio.ontimeupdate = () => {
    updateContentPlayButtons();
    if (isLiveItem()) {
      if (totalTimeSpan) totalTimeSpan.textContent = "DIREKTE";
      return;
    }

    if (!state.isUserSeeking && hasFiniteDuration()) {
      const progressPercent = (globalAudio.currentTime / globalAudio.duration) * 100;
      if (progressBar) progressBar.value = progressPercent;
      if (currentTimeSpan) currentTimeSpan.textContent = formatTime(globalAudio.currentTime);
      if (totalTimeSpan) totalTimeSpan.textContent = formatTime(globalAudio.duration);

      if ("mediaSession" in navigator && "setPositionState" in navigator.mediaSession) {
        try {
          navigator.mediaSession.setPositionState({
            duration: globalAudio.duration,
            playbackRate: globalAudio.playbackRate,
            position: globalAudio.currentTime
          });
        } catch (e) {
          // Ignorer om varighet ikke er støttet av strømmen
        }
      }

      if (globalAudio.currentTime > 5 && state.selectedItem?.title) {
        const now = Date.now();
        if (now - lastLocalProgressSaveAt >= 5000) {
          lastLocalProgressSaveAt = now;
          saveLocalProgress();
        }
        if (now - lastProgressSaveAt >= 30000) {
          lastProgressSaveAt = now;
          const key = state.selectedItem.id || state.selectedItem.title;
          saveProgressToFirestore(key, state.selectedItem);
        }
      }
    }
  };

  globalAudio.onerror = () => {
    saveLocalProgress();
    const currentSrc = globalAudio.currentSrc || globalAudio.src;
    const mediaError = globalAudio.error;

    console.warn("Lydfeil oppsto:", mediaError ? mediaError.code : "ukjent", currentSrc);

    if (!currentSrc || !navigator.onLine) {
      updatePlayIcons(false);
      updateContentPlayButtons();
      return;
    }

    if (globalAudio.dataset.retryCount && Number(globalAudio.dataset.retryCount) >= 1) {
      console.warn("Stopper gjentatte forsøk på ugyldig lydkilde.");
      updatePlayIcons(false);
      updateContentPlayButtons();
      return;
    }

    globalAudio.dataset.retryCount = String((Number(globalAudio.dataset.retryCount || 0)) + 1);
    const currentPos = Number.isFinite(globalAudio.currentTime) ? globalAudio.currentTime : 0;

    setTimeout(() => {
      try {
        globalAudio.src = currentSrc;
        if (hasFiniteDuration()) globalAudio.currentTime = currentPos;
        globalAudio.load();
        globalAudio.play().catch(() => updatePlayIcons(false));
      } catch (err) {
        console.warn("Gjenoppretting feilet:", err);
        updatePlayIcons(false);
      }
    }, 1500);
  };

  globalAudio.onended = async () => {
    if (!state.selectedItem) return;

    const finishedItem = state.selectedItem;
    const finishedKey = finishedItem.id || finishedItem.title;
    clearLocalProgress();

    updatePlayIcons(false);
    updateContentPlayButtons();
    clearSleepTimer();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
    if (progressBar) progressBar.value = 0;
    if (currentTimeSpan) currentTimeSpan.textContent = "0:00";

    if (isLiveItem(finishedItem)) {
      document.getElementById("audio-player-bar")?.classList.remove("hidden");
      return;
    }

    if (finishedItem.title) {
      try {
        await removeFromFirestoreHistory(finishedKey);
      } catch (err) {
        console.error("Kunne ikke fjerne fullført spor fra historikk:", err);
      }

      if (state.selectedItem !== finishedItem) return;

      const fullPlayer = document.getElementById("fullscreen-player");
      if (fullPlayer?.classList.contains("active")) {
        document.getElementById("replay-modal")?.classList.add("active");
        return;
      }

      // Spill neste i køen hvis brukeren har lagt til episoder
      if (playNextInQueue()) return;

      closeFullscreenPlayer();
      document.getElementById("audio-player-bar")?.classList.add("hidden");

      globalAudio.pause();
      globalAudio.autoplay = false;
      globalAudio.loop = false;
      globalAudio.removeAttribute("src");
      globalAudio.load();
      state.selectedItem = null;
    }
  };

  if (progressBar) {
    progressBar.oninput = () => {
      if (!hasFiniteDuration() || isLiveItem()) return;
      state.isUserSeeking = true;
      const seekTime = (progressBar.value / 100) * globalAudio.duration;
      if (currentTimeSpan) currentTimeSpan.textContent = formatTime(seekTime);
    };

    progressBar.onchange = () => {
      if (hasFiniteDuration() && !isLiveItem()) {
        globalAudio.currentTime = (progressBar.value / 100) * globalAudio.duration;
        if (state.selectedItem?.title) {
          const key = state.selectedItem.id || state.selectedItem.title;
          saveProgressToFirestore(key, state.selectedItem);
        }
      }
      state.isUserSeeking = false;
    };
  }
}

function saveLocalProgress() {
  const item = state.selectedItem;
  if (!item || isLiveItem(item) || !Number.isFinite(globalAudio.currentTime) || globalAudio.currentTime <= 0) return;
  try {
    localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify({
      id: String(item.id || item.title),
      audioUrl: item.audioUrl || "",
      currentTime: globalAudio.currentTime,
      updatedAt: Date.now()
    }));
  } catch (error) {
    console.warn("Kunne ikke lagre lokal avspillingsposisjon:", error);
  }
}

function readLocalProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_PROGRESS_KEY) || "null");
    if (!saved || typeof saved !== "object") return null;
    return {
      id: String(saved.id || ""),
      audioUrl: String(saved.audioUrl || ""),
      currentTime: Number(saved.currentTime)
    };
  } catch (error) {
    console.warn("Kunne ikke lese lokal avspillingsposisjon:", error);
    return null;
  }
}

function clearLocalProgress() {
  try {
    localStorage.removeItem(LOCAL_PROGRESS_KEY);
  } catch (error) {
    console.warn("Kunne ikke fjerne lokal avspillingsposisjon:", error);
  }
}
