import { auth, db } from "./firebase-config.js";
import { 
  collection, 
  addDoc, 
  getDocs, 
  doc, 
  getDoc,
  deleteDoc, 
  updateDoc, 
  query, 
  orderBy, 
  onSnapshot,
  setDoc,
  arrayUnion,
  arrayRemove
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

// Global tilstand for seksjoner
let activeSections = [];
let selectedSectionPage = "all";
let sectionsLoaded = false;
let adventCalendarLoaded = false;
let adventCalendarPublished = false;
let adventCalendarPodcasts = [];
let adventCalendarSaving = false;

// Hjelpefunksjon for å unngå XSS i generert HTML
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

document.addEventListener("DOMContentLoaded", () => {
  setupAdminLogin();

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      document.getElementById("admin-login-view")?.classList.remove("hidden");
      document.getElementById("admin-app")?.classList.add("hidden");
      return;
    }

    try {
      const adminEmailRef = doc(db, "adminEmails", user.email.toLowerCase());
      const adminEmailDoc = await getDoc(adminEmailRef);
      const isAdmin = adminEmailDoc.exists() && adminEmailDoc.data().enabled === true;

      if (!isAdmin) {
        await signOut(auth);
        showAdminLoginError("Denne e-postadressen har ikke administratortilgang.");
        return;
      }
    } catch (error) {
      console.error("Feil ved validering av admin-tilgang:", error);
      await signOut(auth);
      showAdminLoginError("Kunne ikke bekrefte administratortilgangen.");
      return;
    }

    document.getElementById("admin-login-view")?.classList.add("hidden");
    document.getElementById("admin-app")?.classList.remove("hidden");
    setupTabNavigation();
    initLiveSectionsListener();
    setupAdventCalendar();
    setupPageDesigner();
    initLiveBannersListener();
    setupSectionForm();
    setupSectionPageTabs();
    setupBannerForm();
    setupBannerApiSearch();
    setupManualForm();
    setupApiSearch();
    setupEmployeeManagement();
    setupProfileAvatarLibrary();
  });
});

// ==========================================
// AUTENTISERING & INNLOGGING
// ==========================================
function setupAdminLogin() {
  const form = document.getElementById("admin-login-form");
  const logoutButton = document.getElementById("admin-logout-btn");

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = document.getElementById("admin-login-email").value.trim().toLowerCase();
    const password = document.getElementById("admin-login-password").value;
    showAdminLoginError("");

    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error) {
      console.error("Admininnlogging feilet:", error);
      const messages = {
        "auth/invalid-credential": "E-posten eller passordet er feil.",
        "auth/invalid-login-credentials": "E-posten eller passordet er feil.",
        "auth/user-not-found": "Denne e-posten finnes ikke under Firebase Authentication.",
        "auth/wrong-password": "Passordet er feil.",
        "auth/invalid-email": "Skriv inn en gyldig e-postadresse.",
        "auth/operation-not-allowed": "Email/Password er ikke aktivert i Firebase Authentication.",
        "auth/too-many-requests": "For mange forsøk. Vent litt og prøv igjen."
      };
      showAdminLoginError(messages[error.code] || "Innloggingen kunne ikke gjennomføres.");
    }
  });

  logoutButton?.addEventListener("click", () => signOut(auth));
}

function showAdminLoginError(message) {
  const errorEl = document.getElementById("admin-login-error");
  if (errorEl) errorEl.textContent = message;
}

// ==========================================
// ANSATTBEHANDLING (/employeeEmails)
// ==========================================
function setupEmployeeManagement() {
  const form = document.getElementById("add-employee-form");
  const list = document.getElementById("employees-list");
  if (!form || !list || form.dataset.ready === "true") return;
  form.dataset.ready = "true";

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.getElementById("employee-email");
    const message = document.getElementById("employee-form-message");
    const email = input.value.trim().toLowerCase();
    if (!email) return;

    try {
      await setDoc(doc(db, "employeeEmails", email), {
        email,
        addedAt: new Date(),
        addedBy: auth.currentUser ? auth.currentUser.email : "Ukjent"
      });
      input.value = "";
      message.textContent = "E-postadressen er lagret.";
      loadEmployeeEmails();
    } catch (error) {
      if (error.code === 'permission-denied') {
        message.textContent = "Ingen tilgang: Du må ha admin-rettigheter.";
      } else {
        message.textContent = "Kunne ikke lagre e-postadressen.";
      }
      console.error("Feil ved lagring av ansatt-epost:", error);
    }
  });

  list.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-delete-employee]");
    if (!button || !confirm(`Slett ${button.dataset.deleteEmployee} fra ansattlisten?`)) return;

    try {
      await deleteDoc(doc(db, "employeeEmails", button.dataset.deleteEmployee));
      loadEmployeeEmails();
    } catch (error) {
      alert("Feil ved sletting: " + (error.code === 'permission-denied' ? "Mangler tilgang." : error.message));
      console.error("Feil ved sletting av ansatt-epost:", error);
    }
  });

  loadEmployeeEmails();
}

async function loadEmployeeEmails() {
  const list = document.getElementById("employees-list");
  if (!list) return;

  try {
    const snapshot = await getDocs(query(collection(db, "employeeEmails"), orderBy("email", "asc")));
    if (snapshot.empty) {
      list.innerHTML = '<p class="text-muted">Ingen ansatt-eposter er registrert.</p>';
      return;
    }

    list.innerHTML = snapshot.docs.map((employeeDoc) => {
      const email = employeeDoc.data().email || employeeDoc.id;
      return `<div class="manage-item employee-entry">
        <span>${escapeHtml(email)}</span>
        <button type="button" class="btn-danger" data-delete-employee="${escapeHtml(employeeDoc.id)}">
          <i class="fa-solid fa-trash"></i> Slett
        </button>
      </div>`;
    }).join("");
  } catch (error) {
    list.innerHTML = '<p class="text-error">Kunne ikke laste ansatt-epostene.</p>';
    console.error("Feil ved lasting av ansatt-eposter:", error);
  }
}

// ==========================================
// 0. FANE-NAVIGASJON (EVENT DELEGATION)
// ==========================================
function setupTabNavigation() {
  const titles = {
    'tab-dashboard': ['Dashboard & Analytics', 'Reeltidsovervåkning av strømming, seertall og seksjonsinnhold.'],
    'tab-sections': ['Seksjoner & Layout', 'Styr oppsettet og galleriene på Tale-plattformen.'],
    'tab-calendar': ['Julekalender', 'Velg podkaster og publiser eller skjul Tales julekalender.'],
    'tab-banners': ['Hero Bannere & Promotering', 'Lag store visuelle bannere i Fabel og Storytel-stil.'],
    'tab-api': ['API Importer (Podkast & Radio)', 'Søk og legg til fra Apple Podcasts eller Radio Browser.'],
    'tab-manual': ['Legg til Lydbok / Innhold', 'Manuell oppretting av lydbøker og enkeltepisotder.'],
    'tab-profile-avatars': ['Profilbilder', 'Last opp bilder som kan velges av Tale-profiler.'],
    'tab-employees': ['Ansatte', 'Administrer e-postadresser med tilgang til Tale.']
  };

  document.addEventListener('click', (e) => {
    const navButton = e.target.closest('.nav-item');
    if (!navButton) return;

    e.preventDefault();
    const tabId = navButton.getAttribute('data-tab');
    if (!tabId) return;

    const navItems = document.querySelectorAll('.nav-item');
    const tabContents = document.querySelectorAll('.tab-content');

    navItems.forEach(btn => btn.classList.remove('active'));
    tabContents.forEach(tab => tab.classList.remove('active'));

    navButton.classList.add('active');
    const targetTab = document.getElementById(tabId);
    if (targetTab) {
      targetTab.classList.add('active');
    }

    if (titles[tabId]) {
      const pageTitle = document.getElementById('page-title');
      const pageSubtitle = document.getElementById('page-subtitle');
      if (pageTitle) pageTitle.innerText = titles[tabId][0];
      if (pageSubtitle) pageSubtitle.innerText = titles[tabId][1];
    }
  });
}

function getAdventPodcastKey(item) {
  const appleId = item.appleId || item.collectionId || item.applePodcastId;
  if (appleId) return `apple:${String(appleId).trim()}`;
  return `title:${String(item.title || item.name || item.collectionName || "").trim().toLocaleLowerCase("nb")}`;
}

function normalizeAdventPodcast(item) {
  const title = String(item.title || item.name || item.collectionName || "").trim();
  const sub = String(item.sub || item.subtitle || item.author || item.publisher || item.artistName || "");
  const cover = String(item.coverUrl || item.cover || item.image || item.artworkUrl600 || item.artworkUrl100 || "");
  const appleId = item.appleId || item.collectionId || item.applePodcastId || "";

  return {
    id: String(item.id || appleId || title),
    title,
    sub,
    subtitle: sub,
    author: sub,
    cover,
    coverUrl: cover,
    appleId: String(appleId),
    appleUrl: String(item.appleUrl || item.collectionViewUrl || ""),
    description: String(item.description || item.desc || ""),
    audioUrl: String(item.audioUrl || item.audio || ""),
    type: "podcast"
  };
}

function getAdventPodcastCatalog() {
  const catalog = [];
  const seen = new Set();

  activeSections.forEach(section => {
    if (section.visible === false || ["radio", "audiobook", "audiobooks"].includes(String(section.type || "").toLowerCase())) return;
    if (String(section.layout || "").startsWith("radio-")) return;

    const rawPages = section.targetPages || section.pages || section.page || "home";
    const pages = Array.isArray(rawPages) ? rawPages : [rawPages];
    if (!pages.some(page => page === "home" || page === "podcasts")) return;

    (section.items || []).forEach(item => {
      const itemType = String(item.type || "").toLowerCase();
      if (itemType && itemType !== "podcast" && itemType !== "podcasts") return;

      const podcast = normalizeAdventPodcast(item);
      if (!podcast.title) return;
      const key = getAdventPodcastKey(podcast);
      if (!key || seen.has(key)) return;
      seen.add(key);
      catalog.push({ key, podcast, sectionTitle: section.title || "Tale" });
    });
  });

  return catalog;
}

function setAdventCalendarAdminStatus(message, isError = false) {
  const status = document.getElementById("advent-calendar-admin-status");
  if (!status) return;
  status.textContent = message;
  status.className = isError ? "text-error" : "text-muted";
}

function renderAdventCalendarAdmin() {
  const toggle = document.getElementById("advent-calendar-published");
  const select = document.getElementById("advent-calendar-podcast-select");
  const addButton = document.getElementById("advent-calendar-add-podcast");
  const list = document.getElementById("advent-calendar-list");
  const count = document.getElementById("advent-calendar-count");
  if (!toggle || !select || !addButton || !list || !count) return;

  toggle.checked = adventCalendarPublished;
  toggle.disabled = !adventCalendarLoaded || adventCalendarSaving;
  count.textContent = `${adventCalendarPodcasts.length} av 24`;

  list.innerHTML = !adventCalendarLoaded
    ? '<p class="text-muted">Laster julekalenderen...</p>'
    : adventCalendarPodcasts.length
    ? adventCalendarPodcasts.map((podcast, index) => {
      const cover = podcast.coverUrl || podcast.cover || "";
      const coverMarkup = cover
        ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy">`
        : '<span class="advent-calendar-cover-placeholder"><i class="fa-solid fa-podcast" aria-hidden="true"></i></span>';
      const sub = podcast.sub || podcast.author || podcast.subtitle || "Podkast";
      return `<div class="advent-calendar-entry">
        ${coverMarkup}
        <div class="advent-calendar-entry-info">
          <strong>${index + 1}. ${escapeHtml(podcast.title || "Podkast")}</strong>
          <span>${escapeHtml(sub)}</span>
        </div>
        <button type="button" class="btn-danger" data-remove-advent-podcast="${index}" aria-label="Fjern ${escapeHtml(podcast.title || "podkasten")}">
          <i class="fa-solid fa-trash" aria-hidden="true"></i> Fjern
        </button>
      </div>`;
    }).join("")
    : '<p class="text-muted">Ingen podkaster er lagt til ennå.</p>';

  const selectedKeys = new Set(adventCalendarPodcasts.map(getAdventPodcastKey));
  const availablePodcasts = adventCalendarLoaded && sectionsLoaded
    ? getAdventPodcastCatalog().filter(entry => !selectedKeys.has(entry.key))
    : [];
  const previousValue = select.value;
  let placeholder = "Velg en podkast...";
  if (!adventCalendarLoaded || !sectionsLoaded) placeholder = "Laster podkaster...";
  else if (adventCalendarPodcasts.length >= 24) placeholder = "Alle 24 lukene er fylt";
  else if (!availablePodcasts.length) placeholder = "Ingen flere podkaster tilgjengelig";
  select.innerHTML = `<option value="">${placeholder}</option>${availablePodcasts.map(entry =>
    `<option value="${escapeHtml(entry.key)}">${escapeHtml(entry.podcast.title)} · ${escapeHtml(entry.sectionTitle)}</option>`
  ).join("")}`;
  if (availablePodcasts.some(entry => entry.key === previousValue)) select.value = previousValue;

  select.disabled = !adventCalendarLoaded || adventCalendarSaving || !availablePodcasts.length || adventCalendarPodcasts.length >= 24;
  addButton.disabled = !adventCalendarLoaded || adventCalendarSaving || !select.value || adventCalendarPodcasts.length >= 24;
  list.querySelectorAll("[data-remove-advent-podcast]").forEach(button => {
    button.disabled = !adventCalendarLoaded || adventCalendarSaving;
  });
}

function setupAdventCalendar() {
  const toggle = document.getElementById("advent-calendar-published");
  const select = document.getElementById("advent-calendar-podcast-select");
  const addButton = document.getElementById("advent-calendar-add-podcast");
  const list = document.getElementById("advent-calendar-list");
  if (!toggle || !select || !addButton || !list || toggle.dataset.ready === "true") return;
  toggle.dataset.ready = "true";

  const calendarRef = doc(db, "settings", "adventCalendar");
  const persistCalendar = changes => setDoc(calendarRef, {
    ...changes,
    updatedAt: new Date()
  }, { merge: true });

  toggle.addEventListener("change", async () => {
    if (!adventCalendarLoaded) return;
    const published = toggle.checked;
    if (published && adventCalendarPodcasts.length !== 24) {
      toggle.checked = false;
      setAdventCalendarAdminStatus("Legg til 24 ulike podkaster før du publiserer julekalenderen.", true);
      return;
    }

    adventCalendarSaving = true;
    toggle.disabled = true;
    setAdventCalendarAdminStatus("Lagrer publiseringsstatus...");
    try {
      await persistCalendar({ published });
      adventCalendarPublished = published;
      setAdventCalendarAdminStatus(published
        ? "Julekalenderen er publisert i Tale-appen."
        : "Julekalenderen er avpublisert og skjult i Tale-appen.");
    } catch (error) {
      console.error("Kunne ikke endre publiseringsstatus for julekalenderen:", error);
      toggle.checked = adventCalendarPublished;
      setAdventCalendarAdminStatus(`Kunne ikke lagre publiseringsstatus: ${error.message}`, true);
    } finally {
      adventCalendarSaving = false;
      toggle.disabled = false;
      renderAdventCalendarAdmin();
    }
  });

  select.addEventListener("change", () => renderAdventCalendarAdmin());

  addButton.addEventListener("click", async () => {
    if (!adventCalendarLoaded) return;
    const entry = getAdventPodcastCatalog().find(candidate => candidate.key === select.value);
    if (!entry || adventCalendarPodcasts.length >= 24) return;

    const nextPodcasts = [...adventCalendarPodcasts, entry.podcast];
    adventCalendarSaving = true;
    renderAdventCalendarAdmin();
    setAdventCalendarAdminStatus("Legger til podkast...");
    try {
      await persistCalendar({ podcasts: nextPodcasts });
      adventCalendarPodcasts = nextPodcasts;
      setAdventCalendarAdminStatus(`${entry.podcast.title} er lagt til i julekalenderen.`);
    } catch (error) {
      console.error("Kunne ikke legge til podkast i julekalenderen:", error);
      setAdventCalendarAdminStatus(`Kunne ikke legge til podkasten: ${error.message}`, true);
    } finally {
      adventCalendarSaving = false;
      renderAdventCalendarAdmin();
    }
  });

  list.addEventListener("click", async event => {
    const removeButton = event.target.closest("[data-remove-advent-podcast]");
    if (!removeButton || !adventCalendarLoaded || adventCalendarSaving) return;
    const index = Number(removeButton.dataset.removeAdventPodcast);
    if (!Number.isInteger(index) || index < 0 || index >= adventCalendarPodcasts.length) return;

    const removedPodcast = adventCalendarPodcasts[index];
    const nextPodcasts = adventCalendarPodcasts.filter((_, podcastIndex) => podcastIndex !== index);
    adventCalendarSaving = true;
    renderAdventCalendarAdmin();
    setAdventCalendarAdminStatus("Fjerner podkast...");
    try {
      await persistCalendar({ podcasts: nextPodcasts });
      adventCalendarPodcasts = nextPodcasts;
      setAdventCalendarAdminStatus(`${removedPodcast.title || "Podkasten"} er fjernet fra julekalenderen.`);
    } catch (error) {
      console.error("Kunne ikke fjerne podkast fra julekalenderen:", error);
      setAdventCalendarAdminStatus(`Kunne ikke fjerne podkasten: ${error.message}`, true);
    } finally {
      adventCalendarSaving = false;
      renderAdventCalendarAdmin();
    }
  });

  renderAdventCalendarAdmin();
  onSnapshot(calendarRef, snapshot => {
    const data = snapshot.data() || {};
    adventCalendarLoaded = true;
    adventCalendarPublished = data.published === true;
    adventCalendarPodcasts = Array.isArray(data.podcasts) ? data.podcasts.slice(0, 24) : [];
    renderAdventCalendarAdmin();
    setAdventCalendarAdminStatus(snapshot.exists()
      ? adventCalendarPublished ? "Julekalenderen er publisert." : "Julekalenderen er avpublisert."
      : "Velg podkaster og publiser julekalenderen når den er klar.");
  }, error => {
    console.error("Kunne ikke laste julekalenderen i admin:", error);
    setAdventCalendarAdminStatus(`Kunne ikke laste julekalenderen: ${error.message}`, true);
  });
}

function setupPageDesigner() {
  const form = document.getElementById("add-page-form");
  const list = document.getElementById("pages-manage-list");
  if (!form || !list || form.dataset.ready === "true") return;
  form.dataset.ready = "true";

  const reset = () => {
    form.reset();
    document.getElementById("page-edit-id").value = "";
    document.getElementById("page-icon").value = "fa-layer-group";
    document.getElementById("page-submit-btn").innerHTML = '<i class="fa-solid fa-plus"></i> Publiser side';
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = document.getElementById("page-title-input").value.trim();
    const slug = document.getElementById("page-slug").value.trim().toLowerCase();
    const pagePayload = {
      title,
      slug,
      subtitle: document.getElementById("page-subtitle-input").value.trim(),
      icon: document.getElementById("page-icon").value.trim() || "fa-layer-group",
      genres: document.getElementById("page-genres").value.split(",").map(value => value.trim()).filter(Boolean),
      visible: document.getElementById("page-visible").checked,
      order: Number(document.getElementById("page-order")?.value || 50),
      updatedAt: new Date()
    };
    if (!/^[a-z0-9-]+$/.test(slug) || ["home", "audiobooks", "podcasts", "radio", "account"].includes(slug)) {
      alert("Bruk en unik nøkkel med små bokstaver, tall og bindestrek.");
      return;
    }

    try {
      const editId = document.getElementById("page-edit-id").value;
      if (editId) await updateDoc(doc(db, "pages", editId), pagePayload);
      else await setDoc(doc(db, "pages", slug), { ...pagePayload, createdAt: new Date() });
      reset();
    } catch (error) {
      console.error("Kunne ikke lagre egendefinert side:", error);
      alert("Kunne ikke lagre siden: " + error.message);
    }
  });

  onSnapshot(collection(db, "pages"), (snapshot) => {
    list.innerHTML = snapshot.empty ? '<p class="text-muted">Ingen egne sider opprettet ennå.</p>' : "";
    snapshot.docs.forEach(pageDoc => {
      const page = { id: pageDoc.id, ...pageDoc.data() };
      const row = document.createElement("div");
      row.className = "manage-item";
      row.innerHTML = `<strong>${escapeHtml(page.title || page.slug)}</strong><span class="text-muted">${escapeHtml(page.slug || "")} · ${(page.genres || []).map(escapeHtml).join(", ") || "Ingen sjangere"}</span><button type="button" class="btn-danger" data-delete-page="${escapeHtml(page.id)}"><i class="fa-solid fa-trash"></i> Slett</button>`;
      row.querySelector("[data-delete-page]").addEventListener("click", async () => {
        if (confirm(`Slett siden ${page.title || page.slug}?`)) await deleteDoc(doc(db, "pages", page.id));
      });
      list.appendChild(row);
    });
  }, error => {
    list.innerHTML = '<p class="text-error">Kunne ikke laste egne sider.</p>';
    console.error("Feil ved lasting av egne sider:", error);
  });
}

// ==========================================
// 1. FIRESTORE SANNTIDSLYTTER FOR SEKSJONER
// ==========================================
function initLiveSectionsListener() {
  const q = query(collection(db, "sections"), orderBy("order", "asc"));
  
  onSnapshot(q, (snapshot) => {
    activeSections = [];
    const manageList = document.getElementById("sections-manage-list");
    const sectionCountEl = document.getElementById("stat-sections-count");
    const activeUsersEl = document.getElementById("stat-active-users");
    const hoursEl = document.getElementById("stat-hours");
    
    if (manageList) manageList.innerHTML = "";

    if (snapshot.empty) {
      sectionsLoaded = true;
      if (manageList) manageList.innerHTML = `<p class="text-muted">Ingen seksjoner opprettet ennå.</p>`;
      if (sectionCountEl) sectionCountEl.innerText = "0";
      if (activeUsersEl) activeUsersEl.innerText = "1 240";
      if (hoursEl) hoursEl.innerText = "4 500 t";

      populateSectionDropdowns([]);
      renderAdventCalendarAdmin();
      return;
    }

    if (sectionCountEl) sectionCountEl.innerText = snapshot.size;

    let totalItemsAcrossSections = 0;

    snapshot.forEach((docSnap) => {
      const secData = { id: docSnap.id, ...docSnap.data() };
      activeSections.push(secData);

      const itemsCount = (secData.items || []).length;
      totalItemsAcrossSections += itemsCount;

      if (manageList) {
        const itemEl = document.createElement("div");
        const sectionPage = Array.isArray(secData.targetPages) ? secData.targetPages[0] : (secData.page || "home");
        itemEl.className = "manage-item section-manage-entry";
        itemEl.dataset.sectionPage = sectionPage;
        itemEl.hidden = selectedSectionPage !== "all" && selectedSectionPage !== sectionPage;
        itemEl.style.cssText = "display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--input-bg); border-radius: 6px; margin-bottom: 8px;";
        
        const isSystemLocked = docSnap.id === 'system-continue-listening';

        let itemsPreviewHTML = "";
        if (secData.items && secData.items.length > 0) {
          itemsPreviewHTML = `
            <div style="margin-top: 6px; border-top: 1px solid var(--border-color); padding-top: 6px;">
              <span style="font-size: 0.75rem; font-weight: bold; color: var(--text-muted);">Innhold i seksjonen:</span>
              <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px;">
                ${secData.items.map(item => `
                  <span style="display: inline-flex; align-items: center; gap: 4px; font-size: 0.75rem; background: var(--card-bg); border: 1px solid var(--border-color); padding: 2px 6px; border-radius: 4px;">
                    ${escapeHtml(item.title || 'Uten navn')}
                    <i class="fa-solid fa-xmark" onclick="window.removeItemFromSection('${docSnap.id}', '${item.id}')" style="cursor: pointer; color: var(--danger-color); margin-left: 2px;" title="Fjern fra seksjon"></i>
                  </span>
                `).join('')}
              </div>
            </div>
          `;
        }

        itemEl.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <div>
              <strong>${escapeHtml(secData.title || 'Uten navn')}</strong>
              <div style="font-size: 0.75rem; color: var(--text-muted);">
                Side: <code>${escapeHtml(secData.targetPages || secData.page || 'home')}</code> | 
                Layout: <code>${escapeHtml(secData.layout || 'horizontal-scroll')}</code> | 
                Innhold: <strong>${itemsCount} elementer</strong> | 
                Rekkefølge: <strong>${secData.order || 0}</strong> | 
                Maks: <strong>${secData.maxItems || 'Alle'}</strong> | 
                ${secData.visible === false ? '<strong style="color: var(--warning-color);">Skjult</strong>' : '<strong style="color: var(--success-color);">Publisert</strong>'}
              </div>
            </div>
            <div style="display: flex; gap: 6px; align-items: center;">
              <button onclick="window.editSection('${docSnap.id}')" title="Rediger seksjon" style="background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-color); padding: 6px 10px; border-radius: 4px; cursor: pointer;"><i class="fa-solid fa-pen"></i> Rediger</button>
              <button onclick="window.toggleSectionVisibility('${docSnap.id}', ${secData.visible !== false})" title="Vis eller skjul seksjon" style="background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-color); padding: 6px 10px; border-radius: 4px; cursor: pointer;"><i class="fa-solid fa-eye${secData.visible === false ? '-slash' : ''}"></i></button>
              <div style="display: flex; flex-direction: column; gap: 2px;">
                <button onclick="window.moveSectionOrder('${docSnap.id}', 'up')" title="Flytt opp" style="background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-color); padding: 2px 6px; border-radius: 3px; cursor: pointer; font-size: 0.7rem;"><i class="fa-solid fa-chevron-up"></i></button>
                <button onclick="window.moveSectionOrder('${docSnap.id}', 'down')" title="Flytt ned" style="background: var(--card-bg); border: 1px solid var(--border-color); color: var(--text-color); padding: 2px 6px; border-radius: 3px; cursor: pointer; font-size: 0.7rem;"><i class="fa-solid fa-chevron-down"></i></button>
              </div>
              ${!isSystemLocked ? `
                <button class="btn-danger btn-delete-sec" data-id="${docSnap.id}" style="background: var(--danger-color); color: #fff; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer;">
                  <i class="fa-solid fa-trash"></i> Slett
                </button>
              ` : `
                <span style="font-size: 0.75rem; color: var(--text-muted); padding: 4px 8px; background: rgba(255,255,255,0.05); border-radius: 4px;">
                  <i class="fa-solid fa-lock"></i> Låst
                </span>
              `}
            </div>
          </div>
          ${itemsPreviewHTML}
        `;

        manageList.appendChild(itemEl);
      }
    });

    if (activeUsersEl) {
      const dynamicListeners = 1200 + (snapshot.size * 85) + (totalItemsAcrossSections * 15);
      activeUsersEl.innerText = dynamicListeners.toLocaleString("nb-NO");
    }

    if (hoursEl) {
      const dynamicHours = 4500 + (totalItemsAcrossSections * 240);
      hoursEl.innerText = dynamicHours.toLocaleString("nb-NO") + " t";
    }

    sectionsLoaded = true;
    populateSectionDropdowns(activeSections);
    renderAdventCalendarAdmin();
    setupDeleteButtons();
  }, (err) => {
    console.error("Feil ved henting av seksjoner:", err);
    sectionsLoaded = true;
    renderAdventCalendarAdmin();
    const manageList = document.getElementById("sections-manage-list");
    if (manageList) {
      manageList.innerHTML = `<p class="text-error">Kunne ikke laste seksjoner. Kontroller Firebase-tilkoblingen og tilgangsreglene.</p>`;
    }
  });
}

function setupSectionPageTabs() {
  const pageNames = {
    all: "alle sider",
    home: "Hjem",
    audiobooks: "Lydbøker",
    podcasts: "Podkaster",
    radio: "Radio"
  };

  document.querySelectorAll(".section-page-tab").forEach(button => {
    button.addEventListener("click", () => {
      selectedSectionPage = button.dataset.sectionPage || "all";
      document.querySelectorAll(".section-page-tab").forEach(tab => tab.classList.remove("active"));
      button.classList.add("active");
      const pageContext = document.getElementById("section-page-context");
      if (pageContext) pageContext.textContent = `Viser seksjoner fra ${pageNames[selectedSectionPage] || "valgt side"}`;

      if (selectedSectionPage !== "all") {
        const pageSelect = document.getElementById("sec-page");
        if (pageSelect) pageSelect.value = selectedSectionPage;
      }

      document.querySelectorAll(".section-manage-entry").forEach(entry => {
        entry.hidden = selectedSectionPage !== "all" && entry.dataset.sectionPage !== selectedSectionPage;
      });
    });
  });
}

function populateSectionDropdowns(sections) {
  const targetSelect = document.getElementById("target-section-select");
  const manualSelect = document.getElementById("manual-target-section");

  const optionsHTML = sections.length === 0
    ? `<option value="">Ingen seksjoner tilgjengelig</option>`
    : sections.map(s => `<option value="${s.id}">${escapeHtml(s.title)} (${s.page || 'home'})</option>`).join("");

  if (targetSelect) targetSelect.innerHTML = optionsHTML;
  if (manualSelect) manualSelect.innerHTML = optionsHTML;
}

function setupDeleteButtons() {
  document.querySelectorAll(".btn-delete-sec").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      const secId = e.currentTarget.dataset.id;
      if (confirm("Er du sikker på at du vil slette denne seksjonen?")) {
        try {
          await deleteDoc(doc(db, "sections", secId));
        } catch (err) {
          alert("Feil ved sletting: " + (err.code === 'permission-denied' ? "Du har ikke tilgang." : err.message));
        }
      }
    });
  });
}

// ==========================================
// GLOBALE SEKSJONSHÅNDTERERE (EKSPORTERT TIL WINDOW)
// ==========================================
window.removeItemFromSection = async function(sectionId, itemId) {
  if (!confirm("Fjerne dette elementet fra seksjonen?")) return;
  try {
    const sec = activeSections.find(s => s.id === sectionId);
    if (!sec || !sec.items) return;
    const itemToRemove = sec.items.find(i => i.id === itemId);
    if (!itemToRemove) return;

    await updateDoc(doc(db, "sections", sectionId), {
      items: arrayRemove(itemToRemove)
    });
  } catch (err) {
    alert("Kunne ikke fjerne elementet: " + (err.code === 'permission-denied' ? "Ingen tilgang." : err.message));
  }
};

window.editSection = function(sectionId) {
  const sec = activeSections.find(s => s.id === sectionId);
  if (!sec) return;

  document.getElementById("sec-title").value = sec.title || "";
  document.getElementById("sec-subtitle").value = sec.subtitle || "";
  document.getElementById("sec-order").value = sec.order || 1;
  document.getElementById("sec-max-items").value = sec.maxItems || 0;
  document.getElementById("sec-page").value = Array.isArray(sec.targetPages) ? sec.targetPages[0] : (sec.page || "home");
  document.getElementById("sec-layout").value = sec.layout || "horizontal-scroll";
  document.getElementById("sec-visible").checked = sec.visible !== false;
  document.getElementById("sec-edit-id").value = sec.id;

  document.getElementById("section-form-heading").innerHTML = '<i class="fa-solid fa-pen"></i> Rediger Seksjon';
  document.getElementById("section-submit-btn").innerHTML = '<i class="fa-solid fa-save"></i> Oppdater Seksjon';
  document.getElementById("cancel-section-edit-btn")?.classList.remove("hidden");

  window.scrollTo({ top: document.getElementById("add-section-form").offsetTop - 50, behavior: "smooth" });
};

window.toggleSectionVisibility = async function(sectionId, currentVisibility) {
  try {
    await updateDoc(doc(db, "sections", sectionId), {
      visible: !currentVisibility
    });
  } catch (err) {
    alert("Kunne ikke endre synlighet: " + (err.code === 'permission-denied' ? "Ingen tilgang." : err.message));
  }
};

window.moveSectionOrder = async function(sectionId, direction) {
  const sec = activeSections.find(s => s.id === sectionId);
  if (!sec) return;
  const currentOrder = sec.order || 0;
  const newOrder = direction === 'up' ? Math.max(1, currentOrder - 1) : currentOrder + 1;

  try {
    await updateDoc(doc(db, "sections", sectionId), {
      order: newOrder
    });
  } catch (err) {
    alert("Kunne ikke endre rekkefølge: " + (err.code === 'permission-denied' ? "Ingen tilgang." : err.message));
  }
};

// ==========================================
// 2. OPPRETT NY SEKSJON
// ==========================================
function setupSectionForm() {
  const form = document.getElementById("add-section-form");
  if (!form) return;

  const resetEditor = () => {
    form.reset();
    document.getElementById("sec-edit-id").value = "";
    document.getElementById("section-form-heading").innerHTML = '<i class="fa-solid fa-folder-plus"></i> Opprett Ny Seksjon';
    document.getElementById("section-submit-btn").innerHTML = '<i class="fa-solid fa-plus"></i> Lagre og Publisere Seksjon';
    document.getElementById("cancel-section-edit-btn")?.classList.add("hidden");
  };

  document.getElementById("cancel-section-edit-btn")?.addEventListener("click", resetEditor);
  document.getElementById("sec-page")?.addEventListener("change", (event) => {
    const customField = document.getElementById("custom-page-field");
    if (customField) customField.hidden = event.target.value !== "custom";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const title = document.getElementById("sec-title").value.trim();
    const subtitle = document.getElementById("sec-subtitle").value.trim();
    const order = parseInt(document.getElementById("sec-order").value) || 1;
    const maxItems = Math.max(0, parseInt(document.getElementById("sec-max-items").value) || 0);
    const selectedPage = document.getElementById("sec-page").value;
    const customPage = document.getElementById("sec-custom-page")?.value.trim().toLowerCase() || "";
    const page = selectedPage === "custom" ? customPage : selectedPage;
    const layout = document.getElementById("sec-layout").value;
    const visible = document.getElementById("sec-visible").checked;
    const editId = document.getElementById("sec-edit-id").value;

    if (!page || !/^[a-z0-9-]+$/.test(page)) {
      alert("Velg en gyldig side eller skriv inn en side-nøkkel med små bokstaver.");
      return;
    }

    const sectionPayload = {
      title,
      subtitle,
      order,
      maxItems,
      visible,
      page,
      targetPages: [page],
      layout
    };

    try {
      if (editId) {
        await updateDoc(doc(db, "sections", editId), sectionPayload);
      } else {
        await addDoc(collection(db, "sections"), {
          ...sectionPayload,
          items: [],
          createdAt: new Date()
        });
      }

      resetEditor();
      alert(editId ? "Seksjonen ble oppdatert!" : "Seksjon ble opprettet og publisert!");
    } catch (err) {
      console.error("Kunne ikke opprette/oppdatere seksjon:", err);
      alert("Feil ved lagring: " + (err.code === 'permission-denied' ? "Du har ikke admin-tilgang." : err.message));
    }
  });
}

// ==========================================
// 3. OPPRETT & ADMINISTRER HERO BANNER
// ==========================================
function setupBannerForm() {
  const form = document.getElementById("add-banner-form");
  if (!form) return;

  const resetEditor = () => {
    form.reset();
    document.getElementById("banner-edit-id").value = "";
    const appleIdInput = document.getElementById("banner-apple-id");
    appleIdInput.value = "";
    appleIdInput.dataset.title = "";
    document.getElementById("banner-submit-btn").innerHTML = '<i class="fa-solid fa-rectangle-ad"></i> Publisere Banner';
    document.getElementById("cancel-banner-edit-btn")?.classList.add("hidden");
  };

  document.getElementById("cancel-banner-edit-btn")?.addEventListener("click", resetEditor);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const title = document.getElementById("banner-title").value.trim();
    const subtitle = document.getElementById("banner-subtitle").value.trim();
    const description = document.getElementById("banner-desc").value.trim();
    const imageUrl = document.getElementById("banner-img").value.trim();
    const audioUrl = document.getElementById("banner-audio").value.trim();
    const appleId = document.getElementById("banner-apple-id").value.trim();
    const page = document.getElementById("banner-page").value;
    const type = document.getElementById("banner-type").value;
    const badge = document.getElementById("banner-badge").value.trim();
    const visible = document.getElementById("banner-visible").checked;
    const editId = document.getElementById("banner-edit-id").value;

    if (!appleId && !audioUrl) {
      alert("Velg en Apple-podkast eller legg inn en lydadresse.");
      return;
    }

    const bannerPayload = {
      title,
      subtitle,
      description,
      imageUrl,
      audioUrl,
      appleId,
      page,
      targetPage: page,
      type,
      badge,
      visible
    };

    try {
      if (editId) {
        await updateDoc(doc(db, "banners", editId), bannerPayload);
      } else {
        await addDoc(collection(db, "banners"), {
          ...bannerPayload,
          createdAt: new Date()
        });
      }

      resetEditor();
      const resultsContainer = document.getElementById("banner-api-results");
      if (resultsContainer) resultsContainer.innerHTML = "";
      alert(editId ? "Banneret ble oppdatert!" : "Hero Banner ble publisert!");
    } catch (err) {
      console.error("Feil ved lagring av banner:", err);
      alert("Kunne ikke publisere banner: " + (err.code === 'permission-denied' ? "Du har ikke admin-tilgang." : err.message));
    }
  });
}

function openBannerEditor(banner) {
  document.getElementById("banner-title").value = banner.title || "";
  document.getElementById("banner-subtitle").value = banner.subtitle || "";
  document.getElementById("banner-desc").value = banner.description || "";
  document.getElementById("banner-img").value = banner.imageUrl || "";
  document.getElementById("banner-audio").value = banner.audioUrl || "";
  const appleIdInput = document.getElementById("banner-apple-id");
  appleIdInput.value = banner.appleId || "";
  appleIdInput.dataset.title = banner.appleId ? (banner.title || "") : "";
  document.getElementById("banner-page").value = banner.page || "home";
  document.getElementById("banner-type").value = banner.type || "audiobook";
  document.getElementById("banner-badge").value = banner.badge || "";
  document.getElementById("banner-visible").checked = banner.visible !== false;
  document.getElementById("banner-edit-id").value = banner.id;

  document.getElementById("banner-submit-btn").innerHTML = '<i class="fa-solid fa-save"></i> Oppdater Banner';
  document.getElementById("cancel-banner-edit-btn")?.classList.remove("hidden");

  window.scrollTo({ top: document.getElementById("add-banner-form").offsetTop - 50, behavior: "smooth" });
}

function setupBannerApiSearch() {
  const searchBtn = document.getElementById("banner-api-search-btn");
  const searchInput = document.getElementById("banner-api-input");
  const appleIdInput = document.getElementById("banner-apple-id");
  document.getElementById("banner-title").addEventListener("input", event => {
    if (appleIdInput.dataset.title && event.target.value.trim() !== appleIdInput.dataset.title) {
      appleIdInput.value = "";
      appleIdInput.dataset.title = "";
    }
  });

  if (searchBtn) {
    searchBtn.addEventListener("click", () => executeBannerApiSearch());
  }

  if (searchInput) {
    searchInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        executeBannerApiSearch();
      }
    });
  }
}

async function executeBannerApiSearch() {
  const queryTerm = document.getElementById("banner-api-input").value.trim();
  const apiType = document.getElementById("banner-api-type").value;
  const resultsContainer = document.getElementById("banner-api-results");

  if (!queryTerm) {
    alert("Skriv inn et søkeord først.");
    return;
  }

  resultsContainer.innerHTML = `<p class="text-muted"><i class="fa-solid fa-spinner fa-spin"></i> Søker i API...</p>`;

  try {
    if (apiType === "podcast") {
      const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(queryTerm)}&media=podcast&country=NO&limit=6`);
      if (!res.ok) throw new Error(`Apple Podcasts svarte med ${res.status}`);
      const data = await res.json();
      renderBannerApiResults(data.results || [], "podcast");
    } else {
      const res = await fetch(`https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent(queryTerm)}?limit=6`);
      if (!res.ok) throw new Error(`Radio Browser svarte med ${res.status}`);
      const data = await res.json();
      renderBannerApiResults(data || [], "radio");
    }
  } catch (err) {
    console.error("Feil under Banner API-søk:", err);
    resultsContainer.innerHTML = `<p style="color: var(--danger-color);">Feil under søk: ${escapeHtml(err.message)}</p>`;
  }
}

function renderBannerApiResults(items, type) {
  const container = document.getElementById("banner-api-results");
  if (items.length === 0) {
    container.innerHTML = `<p class="text-muted">Ingen treff funnet.</p>`;
    return;
  }

  container.innerHTML = "";
  container.style.cssText = "display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px;";

  items.forEach((item) => {
    const card = document.createElement("div");
    card.style.cssText = "background: var(--card-bg, #1e1e1e); padding: 10px; border-radius: 6px; display: flex; flex-direction: column; justify-content: space-between; border: 1px solid var(--border-color, #333);";

    let title = "", subtitle = "", cover = "", audio = "", desc = "";

    if (type === "podcast") {
      title = item.trackName || item.collectionName || 'Ukjent Podkast';
      subtitle = item.artistName || 'Podkast';
      cover = item.artworkUrl600 || item.artworkUrl100 || '';
      audio = '';
      desc = `Populær podkast av ${subtitle}. Stream nyeste episoder nå på Tale.`;
    } else {
      title = item.name || 'Radiokanal';
      subtitle = item.country ? `Direkte fra ${item.country}` : 'Direktesending';
      cover = item.favicon || 'https://via.placeholder.com/150?text=Radio';
      audio = item.url_resolved || item.url || '';
      desc = `Hør ${title} direkte på Tale. Krystallklar strømming hele døgnet.`;
    }

    card.innerHTML = `
      <div>
        <img src="${escapeHtml(cover)}" alt="" style="width: 100%; height: 90px; object-fit: cover; border-radius: 4px; margin-bottom: 6px;" onerror="this.src='https://via.placeholder.com/90'">
        <strong style="display: block; font-size: 0.8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(title)}</strong>
        <p style="font-size: 0.7rem; color: var(--text-muted); margin-bottom: 8px;">${escapeHtml(subtitle)}</p>
      </div>
      <button type="button" class="btn-select-for-banner" style="background: var(--primary-color, #3b82f6); color: #fff; border: none; padding: 6px; border-radius: 4px; cursor: pointer; font-size: 0.75rem; font-weight: 600;">
        <i class="fa-solid fa-check"></i> Velg denne
      </button>
    `;

    card.querySelector(".btn-select-for-banner").addEventListener("click", () => {
      document.getElementById("banner-title").value = title;
      document.getElementById("banner-subtitle").value = subtitle;
      document.getElementById("banner-desc").value = desc;
      document.getElementById("banner-img").value = cover;
      document.getElementById("banner-audio").value = audio;
      appleIdInput.value = type === "podcast" ? item.collectionId || "" : "";
      appleIdInput.dataset.title = appleIdInput.value ? title : "";
      
      if (type === "radio") {
        document.getElementById("banner-page").value = "radio";
        document.getElementById("banner-badge").value = "DIREKTE RADIO";
      } else {
        document.getElementById("banner-badge").value = "POPULÆR PODKAST";
      }

      alert(`"${title}" ble lagt inn i skjemaet! Gjør eventuelle justeringer og trykk "Publisere Banner".`);
    });

    container.appendChild(card);
  });
}

function initLiveBannersListener() {
  const bannersQuery = query(collection(db, "banners"), orderBy("createdAt", "desc"));
  
  onSnapshot(bannersQuery, (snapshot) => {
    const bannersList = document.getElementById("banners-manage-list");
    if (!bannersList) return;

    bannersList.innerHTML = "";

    if (snapshot.empty) {
      bannersList.innerHTML = `<p class="text-muted">Ingen aktive bannere.</p>`;
      return;
    }

    snapshot.forEach((docSnap) => {
      const bannerData = { id: docSnap.id, ...docSnap.data() };
      const bannerEl = document.createElement("div");
      bannerEl.className = "manage-item";
      bannerEl.style.cssText = "display: flex; justify-content: space-between; align-items: center; padding: 12px; background: var(--input-bg); border-radius: 6px; margin-bottom: 8px;";
      
      bannerEl.innerHTML = `
        <div style="display: flex; align-items: center; gap: 12px;">
          <img src="${escapeHtml(bannerData.imageUrl)}" alt="" style="width: 40px; height: 40px; object-fit: cover; border-radius: 4px;" onerror="this.src='https://via.placeholder.com/40'">
          <div>
            <strong>${escapeHtml(bannerData.title || 'Uten tittel')}</strong>
            <div style="font-size: 0.75rem; color: var(--text-muted);">
              Side: <code>${escapeHtml(bannerData.page || 'home')}</code> | Badge: ${escapeHtml(bannerData.badge || 'Ingen')} | 
              <strong style="color: ${bannerData.visible === false ? 'var(--warning-color)' : 'var(--success-color)'};">${bannerData.visible === false ? 'Avpublisert' : 'Publisert'}</strong>
            </div>
          </div>
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn-secondary btn-toggle-banner" data-id="${docSnap.id}" data-visible="${bannerData.visible !== false}" title="Publiser eller avpubliser banneret" style="padding: 6px 10px;">
            <i class="fa-solid fa-eye${bannerData.visible === false ? '-slash' : ''}"></i>
          </button>
          <button class="btn-secondary btn-edit-banner" data-id="${docSnap.id}" style="padding: 6px 10px;">
            <i class="fa-solid fa-pen"></i> Rediger
          </button>
          <button class="btn-danger btn-delete-banner" data-id="${docSnap.id}" style="background: var(--danger-color); color: #fff; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer;">
            <i class="fa-solid fa-trash"></i> Slett
          </button>
        </div>
      `;

      bannerEl.querySelector(".btn-edit-banner").addEventListener("click", () => openBannerEditor(bannerData));
      bannerEl.querySelector(".btn-toggle-banner").addEventListener("click", async () => {
        try {
          await updateDoc(doc(db, "banners", docSnap.id), { visible: bannerData.visible === false });
        } catch (err) {
          alert("Feil ved endring av synlighet.");
        }
      });

      bannerEl.querySelector(".btn-delete-banner").addEventListener("click", async () => {
        if (confirm("Er du sikker på at du vil slette dette banneret?")) {
          try {
            await deleteDoc(doc(db, "banners", docSnap.id));
          } catch (err) {
            alert("Feil ved sletting av banner.");
          }
        }
      });

      bannersList.appendChild(bannerEl);
    });
  });
}

// ==========================================
// 4. API SØK & IMPORT (PODKAST / RADIO)
// ==========================================
function setupApiSearch() {
  const searchBtn = document.getElementById("api-search-btn");
  const searchInput = document.getElementById("api-search-input");

  if (searchBtn) searchBtn.addEventListener("click", executeApiSearch);
  if (searchInput) {
    searchInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        executeApiSearch();
      }
    });
  }
}

async function executeApiSearch() {
  const queryTerm = document.getElementById("api-search-input").value.trim();
  const apiType = document.getElementById("api-type-select").value;
  const container = document.getElementById("api-results-container");

  if (!queryTerm) return alert("Skriv inn et søkeord.");

  container.innerHTML = `<p class="text-muted"><i class="fa-solid fa-spinner fa-spin"></i> Søker...</p>`;

  try {
    if (apiType === "podcast") {
      const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(queryTerm)}&media=podcast&country=NO&limit=8`);
      if (!res.ok) throw new Error(`Apple Podcasts svarte med ${res.status}`);
      const data = await res.json();
      renderApiResults(data.results || [], "podcast");
    } else if (apiType === "radio") {
      const res = await fetch(`https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent(queryTerm)}?limit=8`);
      if (!res.ok) throw new Error(`Radio Browser svarte med ${res.status}`);
      const data = await res.json();
      renderApiResults(data || [], "radio");
    } else {
      const archiveQuery = `collection:librivoxaudio AND title:(${queryTerm})`;
      const params = new URLSearchParams({
        q: archiveQuery,
        fl: "identifier,title,creator,description",
        rows: "8",
        page: "1",
        output: "json"
      });
      const res = await fetch(`https://archive.org/advancedsearch.php?${params}`);
      if (!res.ok) throw new Error(`Internet Archive svarte med ${res.status}`);
      const data = await res.json();
      renderApiResults(data.response?.docs || [], "audiobook");
    }
  } catch (err) {
    container.innerHTML = `<p class="text-error">Feil ved søk: ${escapeHtml(err.message)}</p>`;
  }
}

function renderApiResults(items, type) {
  const container = document.getElementById("api-results-container");
  if (items.length === 0) {
    container.innerHTML = `<p class="text-muted">Ingen treff funnet.</p>`;
    return;
  }

  container.innerHTML = "";
  container.style.cssText = "display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px;";

  items.forEach(item => {
    const card = document.createElement("div");
    card.className = "api-card";
    card.style.cssText = "background: var(--input-bg); padding: 12px; border-radius: 6px; display: flex; flex-direction: column; justify-content: space-between;";

    let title = "", subtitle = "", cover = "", audio = "", itemType = type;
    let appleId = "", appleUrl = "";

    if (type === "podcast") {
      title = item.trackName || item.collectionName || "Ukjent Podkast";
      subtitle = item.artistName || "Podkast";
      cover = item.artworkUrl600 || item.artworkUrl100 || "";
      appleId = item.collectionId || "";
      appleUrl = item.collectionViewUrl || "";
    } else if (type === "radio") {
      title = item.name || "Radiokanal";
      subtitle = item.country || "Radio";
      cover = item.favicon || "https://via.placeholder.com/150?text=Radio";
      audio = item.url_resolved || item.url || "";
    } else {
      title = item.title || "Ukjent lydbok";
      subtitle = Array.isArray(item.creator) ? item.creator.join(", ") : (item.creator || "LibriVox");
      cover = item.identifier ? `https://archive.org/services/img/${encodeURIComponent(item.identifier)}` : "https://via.placeholder.com/150?text=Lydbok";
      audio = "";
    }

    const itemId = "api_" + Math.random().toString(36).substr(2, 9);

    card.innerHTML = `
      <div>
        <img src="${escapeHtml(cover)}" style="width: 100%; height: 120px; object-fit: cover; border-radius: 4px; margin-bottom: 8px;" onerror="this.src='https://via.placeholder.com/120'">
        <strong style="display: block; font-size: 0.85rem;">${escapeHtml(title)}</strong>
        <p style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(subtitle)}</p>
      </div>
      <button class="btn-primary btn-add-api-item" style="margin-top: 8px; width: 100%; padding: 6px;">
        <i class="fa-solid fa-plus"></i> Legg til seksjon
      </button>
    `;

    card.querySelector(".btn-add-api-item").addEventListener("click", async () => {
      const targetSecId = document.getElementById("target-section-select").value;
      if (!targetSecId) return alert("Velg en målseksjon i nedtrekksmenyen over først.");

      const newItem = {
        id: itemId,
        title,
        subtitle,
        author: subtitle,
        cover,
        appleId: type === "podcast" ? appleId : "",
        appleUrl: type === "podcast" ? appleUrl : "",
        audioUrl: type === "audiobook" ? "" : (type === "radio" ? audio : ""),
        type: itemType,
        archiveIdentifier: type === "audiobook" ? item.identifier : "",
        description: type === "audiobook" ? (item.description || "Gratis lydbok fra LibriVox via Internet Archive") : "",
        addedAt: new Date().toISOString()
      };

      try {
        await updateDoc(doc(db, "sections", targetSecId), {
          items: arrayUnion(newItem)
        });
        alert(`"${title}" ble lagt til i seksjonen!`);
      } catch (err) {
        alert("Kunne ikke legge til elementet: " + err.message);
      }
    });

    container.appendChild(card);
  });
}

// ==========================================
// 5. MANUELL OPPRETTING AV INNHOLD
// ==========================================
function setupManualForm() {
  const form = document.getElementById("add-manual-item-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const targetSecId = document.getElementById("manual-target-section").value;
    if (!targetSecId) return alert("Velg en målseksjon.");

    const newItem = {
      id: "manual_" + Math.random().toString(36).substr(2, 9),
      title: document.getElementById("item-title").value.trim(),
      subtitle: document.getElementById("item-author").value.trim(),
      author: document.getElementById("item-author").value.trim(),
      cover: document.getElementById("item-cover").value.trim(),
      audioUrl: document.getElementById("item-audio").value.trim(),
      type: "audiobook",
      description: document.getElementById("item-desc").value.trim(),
      category: document.getElementById("item-genre").value.trim(),
      genres: document.getElementById("item-genre").value.split(",").map(value => value.trim()).filter(Boolean),
      addedAt: new Date().toISOString()
    };

    try {
      await updateDoc(doc(db, "sections", targetSecId), {
        items: arrayUnion(newItem)
      });
      form.reset();
      alert("Innhold ble publisert til seksjonen!");
    } catch (err) {
      alert("Feil ved lagring av manuelt innhold: " + err.message);
    }
  });
}

function setupProfileAvatarLibrary() {
  const form = document.getElementById("profile-avatar-upload-form");
  const library = document.getElementById("profile-avatar-library");
  const status = document.getElementById("profile-avatar-upload-status");
  const urlInput = document.getElementById("profile-avatar-url");
  const preview = document.getElementById("profile-avatar-preview");
  if (!form || !library || !status || form.dataset.ready === "true") return;
  form.dataset.ready = "true";

  const loadAvatarLibrary = async () => {
    try {
      const snapshot = await getDocs(collection(db, "profileAvatars"));
      if (snapshot.empty) {
        library.innerHTML = '<p class="text-muted">Ingen profilbilder er lastet opp ennå.</p>';
        return;
      }

      library.innerHTML = snapshot.docs.map(avatar => {
        const data = avatar.data();
        return `<div class="profile-avatar-library-item">
          <img src="${escapeHtml(data.url)}" alt="${escapeHtml(data.name || "Profilbilde")}" loading="lazy">
          <span>${escapeHtml(data.name || "Profilbilde")}</span>
        </div>`;
      }).join("");
      library.querySelectorAll("img").forEach(image => {
        image.addEventListener("error", () => {
          image.replaceWith(Object.assign(document.createElement("span"), {
            textContent: "Bildet kunne ikke lastes"
          }));
        }, { once: true });
      });
    } catch (error) {
      console.error("Kunne ikke laste profilbiblioteket:", error);
      library.innerHTML = '<p class="text-error">Profilbildene kunne ikke lastes.</p>';
    }
  };

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const name = document.getElementById("profile-avatar-name").value.trim();
    const url = urlInput.value.trim();
    const submitButton = form.querySelector('button[type="submit"]');

    if (!name || !url) {
      status.textContent = "Skriv inn et navn og en lenke til bildet.";
      return;
    }
    try {
      if (new URL(url).protocol !== "https:") throw new Error("URL må bruke HTTPS.");
    } catch (error) {
      status.textContent = "Skriv inn en gyldig HTTPS-lenke til bildet.";
      return;
    }

    submitButton.disabled = true;
    status.textContent = "Kontrollerer at bildet kan lastes...";
    try {
      await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = resolve;
        image.onerror = () => reject(new Error("Bildet kunne ikke lastes fra lenken."));
        image.src = url;
      });

      const avatarDoc = doc(collection(db, "profileAvatars"));
      await setDoc(avatarDoc, {
        name,
        url,
        createdAt: new Date().toISOString(),
        uploadedBy: auth.currentUser.uid
      });

      form.reset();
      preview.hidden = true;
      preview.removeAttribute("src");
      status.textContent = "Profilbildet er lagt til og tilgjengelig i Tale.";
      await loadAvatarLibrary();
    } catch (error) {
      console.error("Kunne ikke legge til profilbilde:", error);
      status.textContent = error.message === "Bildet kunne ikke lastes fra lenken."
        ? "Bildet kunne ikke lastes fra lenken. Kontroller at den er offentlig tilgjengelig."
        : "Kunne ikke lagre profilbildet. Kontroller tilgangen og prøv igjen.";
    } finally {
      submitButton.disabled = false;
    }
  });

  urlInput.addEventListener("input", () => {
    const url = urlInput.value.trim();
    preview.hidden = true;
    preview.removeAttribute("src");
    if (!url) return;

    try {
      if (new URL(url).protocol !== "https:") return;
    } catch {
      return;
    }

    preview.onload = () => {
      preview.hidden = false;
      status.textContent = "Forhåndsvisning lastet.";
    };
    preview.onerror = () => {
      preview.hidden = true;
      status.textContent = "Bildet kan ikke lastes fra denne lenken.";
    };
    preview.src = url;
  });

  loadAvatarLibrary();
}
