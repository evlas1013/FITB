import './styles/theme.css';
import { signInAnonymously } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { DEFAULT_DECK_ID } from './config/firebase-config';
import type { DeckDocument, GameDeckSettings } from './types/game';
import {
  decksCollectionPath,
  findActiveGameIdForUser,
  gameDeckSettingsPath,
  initFirebaseServices,
} from './utils/firebase-client';
import {
  buildGamePageUrl,
  getRequiredElement,
  resolveActiveGameId,
  setActiveGameId,
} from './utils/ui';

interface SubToggleRefs {
  wrapper: HTMLElement;
  checkbox: HTMLInputElement | null;
}

interface PackControlRefs {
  packId: string;
  cardEl: HTMLElement;
  statusPill: HTMLElement;
  masterCheckbox: HTMLInputElement;
  callToggle: SubToggleRefs;
  responseToggle: SubToggleRefs;
}

const { auth, db } = initFirebaseServices();
const initialResolution = resolveActiveGameId();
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
const saveSettingsBtn = getRequiredElement<HTMLButtonElement>('save-settings-btn');
const modalEl = getRequiredElement<HTMLElement>('modal');
const modalMessageEl = getRequiredElement<HTMLElement>('modal-message');
const modalCloseBtn = getRequiredElement<HTMLButtonElement>('modal-close-btn');

const packControls: PackControlRefs[] = [];

function syncRoomUi(gameId: string, preserveAcrossNav: boolean): void {
  roomLabelEl.textContent = `Room: ${gameId}`;
  navPlayLink.href = buildGamePageUrl('sender.html', gameId);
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

function syncSubToggleVisual(toggle: SubToggleRefs): void {
  const isSelected = Boolean(toggle.checkbox?.checked);
  toggle.wrapper.classList.toggle('is-selected', isSelected);
}

function syncPackCardState(refs: PackControlRefs): void {
  syncSubToggleVisual(refs.callToggle);
  syncSubToggleVisual(refs.responseToggle);

  const available = [refs.callToggle.checkbox, refs.responseToggle.checkbox].filter(
    (cb): cb is HTMLInputElement => cb !== null
  );
  const checkedCount = available.filter((cb) => cb.checked).length;

  refs.masterCheckbox.checked = available.length > 0 && checkedCount === available.length;
  refs.masterCheckbox.indeterminate = checkedCount > 0 && checkedCount < available.length;

  refs.cardEl.classList.remove('is-active', 'is-partial');
  if (available.length > 0 && checkedCount === available.length) {
    refs.cardEl.classList.add('is-active');
    refs.statusPill.textContent = 'ON';
  } else if (checkedCount > 0) {
    refs.cardEl.classList.add('is-partial');
    refs.statusPill.textContent = 'PARTIAL';
  } else {
    refs.statusPill.textContent = 'OFF';
  }
}

function updateSummary(): void {
  const callCount = packControls.filter((p) => p.callToggle.checkbox?.checked).length;
  const responseCount = packControls.filter((p) => p.responseToggle.checkbox?.checked).length;
  selectionSummaryEl.textContent = `${callCount} Call · ${responseCount} Response deck${responseCount === 1 ? '' : 's'} active`;
}

function createSubToggle(
  id: string,
  labelText: string,
  count: number,
  checked: boolean,
  variant: 'call' | 'response'
): SubToggleRefs {
  const isDisabled = count === 0;
  const wrapper = document.createElement('label');
  wrapper.className = `deck-chip ${variant === 'call' ? 'chip-call' : 'chip-response'}`;
  if (isDisabled) {
    wrapper.classList.add('is-disabled');
  }

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = id;
  checkbox.checked = !isDisabled && checked;
  checkbox.disabled = isDisabled;
  checkbox.className = 'sr-only';

  const text = document.createElement('span');
  text.textContent = labelText;

  const badge = document.createElement('span');
  badge.className = 'deck-chip-count';
  badge.textContent = String(count);

  wrapper.appendChild(checkbox);
  wrapper.appendChild(text);
  wrapper.appendChild(badge);

  return { wrapper, checkbox: isDisabled ? null : checkbox };
}

function renderPackCards(
  docs: QueryDocumentSnapshot[],
  selectedCallIds: Set<string>,
  selectedResponseIds: Set<string>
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
    const callCount = cards.filter((c) => c.type === 'call').length;
    const responseCount = cards.filter((c) => c.type === 'response').length;

    const cardEl = document.createElement('div');
    cardEl.className = 'pack-card';

    // Whole header toggles the entire pack on/off
    const headerLabel = document.createElement('label');
    headerLabel.className = 'pack-header-toggle';

    const masterCheckbox = document.createElement('input');
    masterCheckbox.type = 'checkbox';
    masterCheckbox.className = 'sr-only';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'min-w-0 flex-1';

    const titleEl = document.createElement('h3');
    titleEl.className = 'font-display font-bold text-base text-white leading-snug break-words';
    titleEl.textContent = deckDoc.id;

    const subtitleEl = document.createElement('span');
    subtitleEl.className = 'text-xs text-slate-400';
    subtitleEl.textContent = `${cards.length} total card${cards.length === 1 ? '' : 's'}`;

    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(subtitleEl);

    const statusPill = document.createElement('span');
    statusPill.className = 'pack-status-pill';
    statusPill.textContent = 'OFF';

    headerLabel.appendChild(masterCheckbox);
    headerLabel.appendChild(titleWrap);
    headerLabel.appendChild(statusPill);
    cardEl.appendChild(headerLabel);

    // Full-span selectable Call & Response chips
    const subGroup = document.createElement('div');
    subGroup.className = 'flex flex-col gap-2 pt-2 border-t border-white/10';

    const callToggle = createSubToggle(
      `call-${deckDoc.id}`,
      'Call Cards',
      callCount,
      selectedCallIds.has(deckDoc.id),
      'call'
    );
    const responseToggle = createSubToggle(
      `response-${deckDoc.id}`,
      'Response Cards',
      responseCount,
      selectedResponseIds.has(deckDoc.id),
      'response'
    );

    subGroup.appendChild(callToggle.wrapper);
    subGroup.appendChild(responseToggle.wrapper);
    cardEl.appendChild(subGroup);

    const refs: PackControlRefs = {
      packId: deckDoc.id,
      cardEl,
      statusPill,
      masterCheckbox,
      callToggle,
      responseToggle,
    };

    masterCheckbox.addEventListener('change', () => {
      const nextChecked = masterCheckbox.checked;
      if (refs.callToggle.checkbox) refs.callToggle.checkbox.checked = nextChecked;
      if (refs.responseToggle.checkbox) refs.responseToggle.checkbox.checked = nextChecked;
      syncPackCardState(refs);
      updateSummary();
    });

    refs.callToggle.checkbox?.addEventListener('change', () => {
      syncPackCardState(refs);
      updateSummary();
    });

    refs.responseToggle.checkbox?.addEventListener('change', () => {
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

    const settingsData = settingsDocSnap.exists()
      ? (settingsDocSnap.data() as Partial<GameDeckSettings>)
      : { responseDecks: [DEFAULT_DECK_ID], callDecks: [DEFAULT_DECK_ID] };

    const selectedCallIds = new Set(
      Array.isArray(settingsData.callDecks) ? settingsData.callDecks : []
    );
    const selectedResponseIds = new Set(
      Array.isArray(settingsData.responseDecks) ? settingsData.responseDecks : []
    );

    renderPackCards(decksSnapshot.docs, selectedCallIds, selectedResponseIds);
  } catch (error) {
    console.error('Error fetching decks:', error);
    showModal('An error occurred while fetching decks.');
  }
}

async function saveDeckSettings(): Promise<void> {
  try {
    const selectedCallDecks = packControls
      .filter((p) => p.callToggle.checkbox?.checked)
      .map((p) => p.packId);

    const selectedResponseDecks = packControls
      .filter((p) => p.responseToggle.checkbox?.checked)
      .map((p) => p.packId);

    if (selectedResponseDecks.length === 0 || selectedCallDecks.length === 0) {
      showModal('Please select at least one Call deck and one Response deck.');
      return;
    }

    await setDoc(doc(db, gameDeckSettingsPath(activeGameId)), {
      responseDecks: selectedResponseDecks,
      callDecks: selectedCallDecks,
    } satisfies GameDeckSettings);

    setActiveGameId(activeGameId);
    hasResolvedActiveGame = true;
    syncRoomUi(activeGameId, true);

    showModal('Deck settings saved successfully!');
  } catch (error) {
    console.error('Error saving settings:', error);
    showModal('An error occurred while saving settings.');
  }
}

selectAllBtn.addEventListener('click', () => {
  packControls.forEach((refs) => {
    if (refs.callToggle.checkbox) refs.callToggle.checkbox.checked = true;
    if (refs.responseToggle.checkbox) refs.responseToggle.checkbox.checked = true;
    syncPackCardState(refs);
  });
  updateSummary();
});

clearAllBtn.addEventListener('click', () => {
  packControls.forEach((refs) => {
    if (refs.callToggle.checkbox) refs.callToggle.checkbox.checked = false;
    if (refs.responseToggle.checkbox) refs.responseToggle.checkbox.checked = false;
    syncPackCardState(refs);
  });
  updateSummary();
});

async function init(): Promise<void> {
  try {
    const userCredential = await signInAnonymously(auth);
    if (!hasResolvedActiveGame) {
      const userActiveGameId = await findActiveGameIdForUser(db, userCredential.user.uid);
      if (userActiveGameId) {
        activeGameId = userActiveGameId;
        hasResolvedActiveGame = true;
        setActiveGameId(activeGameId);
      }
      syncRoomUi(activeGameId, hasResolvedActiveGame);
    }
    await fetchAndRenderDecks();
    saveSettingsBtn.addEventListener('click', () => void saveDeckSettings());
  } catch (error) {
    console.error('Error initializing Deck Settings:', error);
    showModal('Could not connect to Firebase.');
  }
}

void init();
