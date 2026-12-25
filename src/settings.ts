import './styles/theme.css';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import type { DeckDocument, GameDeckSettings } from './types/game';
import {
  decksCollectionPath,
  ensureAuthenticatedUser,
  findActiveGameIdForUser,
  gameDeckSettingsPath,
  getDefaultSelectedDeckIds,
  initFirebaseServices,
  mergeAndReshuffleDrawDecks,
} from './utils/firebase-client';
import {
  buildGamePageUrl,
  getRequiredElement,
  resolveActiveGameId,
  setActiveGameId,
  setCachedSelectedDecks,
} from './utils/ui';

interface PackControlRefs {
  packId: string;
  cardEl: HTMLElement;
  statusPill: HTMLElement;
  masterCheckbox: HTMLInputElement;
}

const { auth, db } = initFirebaseServices();
const initialResolution = resolveActiveGameId();
const returnToParam = new URLSearchParams(window.location.search).get('returnTo');
const shouldReturnToReceiver = returnToParam === 'receiver';
let activeGameId = initialResolution.gameId;
let hasResolvedActiveGame = initialResolution.source !== 'default';

const brandHomeLink = getRequiredElement<HTMLAnchorElement>('brand-home-link');
const navHomeLink = getRequiredElement<HTMLAnchorElement>('nav-home-link');
const navEditorLink = getRequiredElement<HTMLAnchorElement>('nav-editor-link');
const navPlayLink = getRequiredElement<HTMLAnchorElement>('nav-play-link');
const roomLabelEl = getRequiredElement<HTMLElement>('room-label');
const selectionSummaryEl = getRequiredElement<HTMLElement>('selection-summary');
const packGridEl = getRequiredElement<HTMLElement>('pack-grid');
const selectAllBtn = getRequiredElement<HTMLButtonElement>('select-all-btn');
const clearAllBtn = getRequiredElement<HTMLButtonElement>('clear-all-btn');
const modalEl = getRequiredElement<HTMLElement>('modal');
const modalMessageEl = getRequiredElement<HTMLElement>('modal-message');
const modalCloseBtn = getRequiredElement<HTMLButtonElement>('modal-close-btn');

const packControls: PackControlRefs[] = [];
let savedPackIds = new Set<string>();
let isSavingAndReturning = false;
let hasLoadedDecks = false;

function syncRoomUi(gameId: string, preserveAcrossNav: boolean): void {
  roomLabelEl.textContent = `Room: ${gameId}`;
  if (shouldReturnToReceiver) {
    navPlayLink.href = buildGamePageUrl('receiver.html', gameId);
    navPlayLink.textContent = 'Back to Display';
  } else {
    navPlayLink.href = buildGamePageUrl('sender.html', gameId);
    navPlayLink.textContent = 'Play Game';
  }
  navEditorLink.href = preserveAcrossNav ? buildGamePageUrl('DeckEditor.html', gameId) : 'DeckEditor.html';
  navHomeLink.href = preserveAcrossNav ? buildGamePageUrl('index.html', gameId) : 'index.html';
  brandHomeLink.href = preserveAcrossNav ? buildGamePageUrl('index.html', gameId) : 'index.html';
}

if (initialResolution.source === 'url') {
  setActiveGameId(activeGameId);
}
if (hasResolvedActiveGame) {
  syncRoomUi(activeGameId, true);
}

function showModal(message: string): void {
  modalMessageEl.textContent = message;
  modalEl.classList.remove('hidden');
}

modalCloseBtn.addEventListener('click', () => {
  modalEl.classList.add('hidden');
});

function syncPackCardState(refs: PackControlRefs): void {
  const isActive = refs.masterCheckbox.checked;
  refs.cardEl.classList.toggle('is-active', isActive);
  refs.statusPill.textContent = isActive ? 'ON' : 'OFF';
}

function updateSummary(): void {
  const activeCount = packControls.filter((p) => p.masterCheckbox.checked).length;
  selectionSummaryEl.textContent = `${activeCount} pack${activeCount === 1 ? '' : 's'} active`;
}

function renderPackCards(
  docs: QueryDocumentSnapshot[],
  selectedPackIds: Set<string>
): void {
  packGridEl.textContent = '';
  packControls.length = 0;

  if (docs.length === 0) {
    const emptyP = document.createElement('p');
    emptyP.className = 'text-slate-400 italic col-span-full text-center py-8';
    emptyP.textContent = 'No packs found. Open Deck Editor to create or seed decks.';
    packGridEl.appendChild(emptyP);
    updateSummary();
    return;
  }

  const sortedDocs = [...docs].sort((a, b) => a.id.localeCompare(b.id));

  sortedDocs.forEach((deckDoc) => {
    const data = deckDoc.data() as Partial<DeckDocument>;
    const cards = Array.isArray(data.cards) ? data.cards : [];

    const cardEl = document.createElement('div');
    cardEl.className = 'pack-card';

    // Whole card header toggles the pack on/off
    const headerLabel = document.createElement('label');
    headerLabel.className = 'pack-header-toggle';

    const masterCheckbox = document.createElement('input');
    masterCheckbox.type = 'checkbox';
    masterCheckbox.className = 'sr-only';
    masterCheckbox.checked = selectedPackIds.has(deckDoc.id);

    const titleWrap = document.createElement('div');
    titleWrap.className = 'min-w-0 flex-1';

    const titleEl = document.createElement('h3');
    titleEl.className = 'font-display font-bold text-base text-white leading-snug break-words';
    titleEl.textContent = deckDoc.id;

    const subtitleEl = document.createElement('span');
    subtitleEl.className = 'text-xs text-slate-400';
    subtitleEl.textContent = `${cards.length} card${cards.length === 1 ? '' : 's'}`;

    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(subtitleEl);

    const statusPill = document.createElement('span');
    statusPill.className = 'pack-status-pill';
    statusPill.textContent = 'OFF';

    headerLabel.appendChild(masterCheckbox);
    headerLabel.appendChild(titleWrap);
    headerLabel.appendChild(statusPill);
    cardEl.appendChild(headerLabel);

    const refs: PackControlRefs = {
      packId: deckDoc.id,
      cardEl,
      statusPill,
      masterCheckbox,
    };

    masterCheckbox.addEventListener('change', () => {
      syncPackCardState(refs);
      updateSummary();
    });

    syncPackCardState(refs);
    packControls.push(refs);
    packGridEl.appendChild(cardEl);
  });

  updateSummary();
}

async function fetchAndRenderDecks(): Promise<void> {
  try {
    const [decksSnapshot, settingsDocSnap] = await Promise.all([
      getDocs(collection(db, decksCollectionPath())),
      getDoc(doc(db, gameDeckSettingsPath(activeGameId))),
    ]);

    const fallbackDecks = getDefaultSelectedDeckIds();
    const settingsData = settingsDocSnap.exists()
      ? (settingsDocSnap.data() as Partial<GameDeckSettings>)
      : { responseDecks: fallbackDecks, callDecks: fallbackDecks };

    const selectedPackIds = new Set([
      ...(Array.isArray(settingsData.callDecks) ? settingsData.callDecks : []),
      ...(Array.isArray(settingsData.responseDecks) ? settingsData.responseDecks : []),
    ]);
    savedPackIds = new Set(selectedPackIds);

    renderPackCards(decksSnapshot.docs, selectedPackIds);
    hasLoadedDecks = true;
  } catch (error) {
    console.error('Error fetching decks:', error);
    showModal('An error occurred while fetching decks.');
  }
}

async function saveDeckSettings(): Promise<boolean> {
  try {
    const selectedPacks = packControls
      .filter((p) => p.masterCheckbox.checked)
      .map((p) => p.packId);

    if (selectedPacks.length === 0) {
      showModal('Please select at least one pack.');
      return false;
    }

    const addedDeckIds = selectedPacks.filter((id) => !savedPackIds.has(id));

    await setDoc(doc(db, gameDeckSettingsPath(activeGameId)), {
      responseDecks: selectedPacks,
      callDecks: selectedPacks,
    } satisfies GameDeckSettings);
    setCachedSelectedDecks(selectedPacks);

    // If new deck(s) were added mid-game, merge their cards into CallDraw/ResponseDraw and reshuffle.
    // Removed decks are intentionally left alone until the draw arrays empty and refresh.
    if (addedDeckIds.length > 0) {
      await mergeAndReshuffleDrawDecks(db, activeGameId, addedDeckIds);
    }

    savedPackIds = new Set(selectedPacks);
    setActiveGameId(activeGameId);
    hasResolvedActiveGame = true;
    syncRoomUi(activeGameId, true);
    return true;
  } catch (error) {
    console.error('Error saving settings:', error);
    showModal('An error occurred while saving settings.');
    return false;
  }
}

navPlayLink.addEventListener('click', (event) => {
  if (!hasLoadedDecks) return;
  event.preventDefault();
  if (isSavingAndReturning) return;

  const targetUrl = navPlayLink.href;
  const originalLabel = navPlayLink.textContent ?? (shouldReturnToReceiver ? 'Back to Display' : 'Play Game');
  isSavingAndReturning = true;
  navPlayLink.textContent = 'Saving...';

  void saveDeckSettings()
    .then((saved) => {
      if (saved) {
        window.location.href = targetUrl;
      } else {
        navPlayLink.textContent = originalLabel;
      }
    })
    .finally(() => {
      isSavingAndReturning = false;
    });
});

selectAllBtn.addEventListener('click', () => {
  packControls.forEach((refs) => {
    refs.masterCheckbox.checked = true;
    syncPackCardState(refs);
  });
  updateSummary();
});

clearAllBtn.addEventListener('click', () => {
  packControls.forEach((refs) => {
    refs.masterCheckbox.checked = false;
    syncPackCardState(refs);
  });
  updateSummary();
});

async function init(): Promise<void> {
  try {
    const user = await ensureAuthenticatedUser(auth);
    if (!hasResolvedActiveGame) {
      const userActiveGameId = await findActiveGameIdForUser(db, user.uid);
      if (userActiveGameId) {
        activeGameId = userActiveGameId;
        hasResolvedActiveGame = true;
        setActiveGameId(activeGameId);
      }
      syncRoomUi(activeGameId, hasResolvedActiveGame);
    }
    await fetchAndRenderDecks();
  } catch (error) {
    console.error('Error initializing Deck Settings:', error);
    showModal('Could not connect to Firebase.');
  }
}

void init();
