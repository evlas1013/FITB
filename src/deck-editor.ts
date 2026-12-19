import './styles/theme.css';
import { signInAnonymously } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from 'firebase/firestore';
import { DEFAULT_CARDS, DEFAULT_DECK_ID } from './config/firebase-config';
import type { Card, CardType, DeckDocument } from './types/game';
import { decksCollectionPath, initFirebaseServices } from './utils/firebase-client';
import {
  buildGamePageUrl,
  getCardFontSize,
  getRequiredElement,
  resolveActiveGameId,
  setActiveGameId,
} from './utils/ui';

const { auth, db } = initFirebaseServices();
const activeGameResolution = resolveActiveGameId();
if (activeGameResolution.source === 'url') {
  setActiveGameId(activeGameResolution.gameId);
}

const brandHomeLink = getRequiredElement<HTMLAnchorElement>('brand-home-link');
const navHomeLink = getRequiredElement<HTMLAnchorElement>('nav-home-link');
const navSettingsLink = getRequiredElement<HTMLAnchorElement>('nav-settings-link');
const navPlayLink = getRequiredElement<HTMLAnchorElement>('nav-play-link');

if (activeGameResolution.source !== 'default') {
  const activeGameId = activeGameResolution.gameId;
  brandHomeLink.href = buildGamePageUrl('index.html', activeGameId);
  navHomeLink.href = buildGamePageUrl('index.html', activeGameId);
  navSettingsLink.href = buildGamePageUrl('settings.html', activeGameId);
  navPlayLink.href = buildGamePageUrl('sender.html', activeGameId);
}

let currentDeckId: string | null = null;
let currentDeckCards: Card[] = [];
let selectedCardIndex = -1;
let currentDeckType: CardType = 'response';
let pendingConfirmCallback: (() => Promise<void>) | null = null;

const deckTypeToggleEl = getRequiredElement<HTMLElement>('deck-type-toggle');
const deckListEl = getRequiredElement<HTMLSelectElement>('deck-list');
const currentDeckTitleEl = getRequiredElement<HTMLElement>('current-deck-title');
const cardDisplayEl = getRequiredElement<HTMLElement>('card-display');
const newCardInput = getRequiredElement<HTMLInputElement>('new-card-text');
const newDeckInput = getRequiredElement<HTMLInputElement>('new-deck-name');
const addCardBtn = getRequiredElement<HTMLButtonElement>('add-card-btn');
const saveDeckBtn = getRequiredElement<HTMLButtonElement>('save-deck-btn');
const createNewDeckBtn = getRequiredElement<HTMLButtonElement>('create-new-deck-btn');
const deleteDeckBtn = getRequiredElement<HTMLButtonElement>('delete-deck-btn');

const modalEl = getRequiredElement<HTMLElement>('modal');
const modalMessageEl = getRequiredElement<HTMLElement>('modal-message');
const modalCloseBtn = getRequiredElement<HTMLButtonElement>('modal-close-btn');
const modalCancelBtn = getRequiredElement<HTMLButtonElement>('modal-cancel-btn');

function showModal(message: string): void {
  pendingConfirmCallback = null;
  modalMessageEl.textContent = message;
  modalCloseBtn.textContent = 'OK';
  modalCancelBtn.classList.add('hidden');
  modalEl.classList.remove('hidden');
}

function showConfirmModal(message: string, onConfirm: () => Promise<void>): void {
  pendingConfirmCallback = onConfirm;
  modalMessageEl.textContent = message;
  modalCloseBtn.textContent = 'Delete';
  modalCancelBtn.classList.remove('hidden');
  modalEl.classList.remove('hidden');
}

modalCancelBtn.addEventListener('click', () => {
  pendingConfirmCallback = null;
  modalEl.classList.add('hidden');
});

modalCloseBtn.addEventListener('click', async () => {
  const cb = pendingConfirmCallback;
  pendingConfirmCallback = null;
  modalEl.classList.add('hidden');
  if (cb) {
    await cb();
  }
});

function renderCards(): void {
  cardDisplayEl.textContent = '';
  selectedCardIndex = -1;

  const filtered = currentDeckCards
    .map((card, originalIndex) => ({ card, originalIndex }))
    .filter(({ card }) => card.type === currentDeckType);

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'card-placeholder';
    empty.textContent =
      currentDeckType === 'call'
        ? 'No call cards yet. Add a prompt containing ___!'
        : 'No response cards yet. Add your first hilarious answer!';
    cardDisplayEl.appendChild(empty);
    return;
  }

  filtered.forEach(({ card, originalIndex }) => {
    const cardEl = document.createElement('div');
    cardEl.className =
      currentDeckType === 'call' ? 'card-playing card-call-style' : 'card-playing';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'card-delete-btn';
    deleteBtn.title = 'Remove card from deck';
    deleteBtn.setAttribute('aria-label', 'Remove card from deck');
    deleteBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
    deleteBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (selectedCardIndex === originalIndex) {
        newCardInput.value = '';
      }
      currentDeckCards.splice(originalIndex, 1);
      renderCards();
    });
    cardEl.appendChild(deleteBtn);

    const p = document.createElement('div');
    p.className = 'card-face-text';
    p.style.fontSize = getCardFontSize(card.value);
    p.textContent = card.value;
    cardEl.appendChild(p);

    cardEl.addEventListener('click', () => {
      cardDisplayEl.querySelector('.card-playing.active-deck')?.classList.remove('active-deck');
      cardEl.classList.add('active-deck');
      newCardInput.value = card.value;
      selectedCardIndex = originalIndex;
    });

    cardDisplayEl.appendChild(cardEl);
  });
}

async function fetchDecks(prevDeckId: string | null = null): Promise<void> {
  try {
    deckListEl.textContent = '';
    const loadingOption = document.createElement('option');
    loadingOption.value = '';
    loadingOption.textContent = 'Loading decks...';
    loadingOption.disabled = true;
    loadingOption.selected = true;
    deckListEl.appendChild(loadingOption);

    const decksCol = collection(db, decksCollectionPath());
    const querySnapshot = await getDocs(decksCol);
    const deckIds = querySnapshot.docs.map((d) => d.id);

    if (deckIds.length === 0) {
      await setDoc(doc(decksCol, DEFAULT_DECK_ID), { cards: DEFAULT_CARDS } satisfies DeckDocument);
      await fetchDecks(DEFAULT_DECK_ID);
      return;
    }

    deckListEl.textContent = '';
    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent = 'Select a Deck...';
    placeholderOpt.disabled = true;
    placeholderOpt.selected = true;
    deckListEl.appendChild(placeholderOpt);

    let shouldLoadDeck = false;
    deckIds.forEach((id) => {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      deckListEl.appendChild(opt);
      if (prevDeckId && id === prevDeckId) {
        shouldLoadDeck = true;
      }
    });

    if (shouldLoadDeck && prevDeckId) {
      await loadDeck(prevDeckId);
      deckListEl.value = prevDeckId;
    } else {
      currentDeckId = null;
      currentDeckCards = [];
      currentDeckTitleEl.textContent = 'No Deck Selected';
      renderCards();
      addCardBtn.disabled = true;
      saveDeckBtn.disabled = true;
      deleteDeckBtn.disabled = true;
    }
  } catch (error) {
    console.error('Error fetching decks:', error);
    showModal('An error occurred while fetching decks.');
  }
}

async function loadDeck(deckId: string): Promise<void> {
  if (!deckId) return;
  try {
    const snap = await getDoc(doc(db, decksCollectionPath(), deckId));
    if (snap.exists()) {
      const data = snap.data() as Partial<DeckDocument>;
      currentDeckId = deckId;
      currentDeckCards = Array.isArray(data.cards) ? [...data.cards] : [];
      currentDeckTitleEl.textContent = `Editing: ${currentDeckId}`;
      renderCards();
      addCardBtn.disabled = false;
      saveDeckBtn.disabled = false;
      deleteDeckBtn.disabled = currentDeckId === DEFAULT_DECK_ID;
    } else {
      showModal('Deck not found.');
    }
  } catch (error) {
    console.error('Error loading deck:', error);
    showModal('An error occurred while loading the deck.');
  }
}

function countBlanks(text: string): number {
  return (text.match(/___/g) ?? []).length;
}

function addCard(): void {
  const cardText = newCardInput.value.trim();
  if (!cardText) {
    showModal('Card text cannot be empty.');
    return;
  }
  if (currentDeckType === 'call' && countBlanks(cardText) !== 1) {
    showModal("Call Cards must contain exactly one blank ('___').");
    return;
  }

  if (selectedCardIndex >= 0 && currentDeckCards[selectedCardIndex]) {
    currentDeckCards[selectedCardIndex] = {
      value: cardText,
      type: currentDeckCards[selectedCardIndex].type,
    };
    selectedCardIndex = -1;
  } else {
    currentDeckCards.push({ value: cardText, type: currentDeckType });
  }

  renderCards();
  newCardInput.value = '';
}

async function saveDeck(): Promise<void> {
  if (!currentDeckId) {
    showModal('Please select or create a deck first.');
    return;
  }
  const invalidCallCard = currentDeckCards.find(
    (card) => card.type === 'call' && countBlanks(card.value) !== 1
  );
  if (invalidCallCard) {
    showModal("All 'Call Cards' must contain exactly one blank ('___'). Please fix before saving.");
    return;
  }

  try {
    await setDoc(doc(db, decksCollectionPath(), currentDeckId), {
      cards: currentDeckCards,
    } satisfies DeckDocument);
    showModal('Deck saved successfully!');
  } catch (error) {
    console.error('Error saving deck:', error);
    showModal('An error occurred while saving the deck.');
  }
}

function deleteDeck(): void {
  if (!currentDeckId || currentDeckId === DEFAULT_DECK_ID) {
    showModal('Please select a custom deck to delete.');
    return;
  }
  const deckToDelete = currentDeckId;
  showConfirmModal(`Delete "${deckToDelete}"? This action cannot be undone.`, async () => {
    try {
      await deleteDoc(doc(db, decksCollectionPath(), deckToDelete));
      currentDeckId = null;
      currentDeckCards = [];
      currentDeckTitleEl.textContent = 'No Deck Selected';
      renderCards();
      addCardBtn.disabled = true;
      saveDeckBtn.disabled = true;
      deleteDeckBtn.disabled = true;
      await fetchDecks();
      showModal('Deck deleted successfully!');
    } catch (error) {
      console.error('Error deleting deck:', error);
      showModal('An error occurred while deleting the deck.');
    }
  });
}

async function createNewDeck(): Promise<void> {
  const newName = newDeckInput.value.trim().slice(0, 100);
  if (!newName) {
    showModal('Please enter a name for the new deck.');
    return;
  }
  try {
    const docRef = doc(collection(db, decksCollectionPath()), newName);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      showModal(`A deck named "${newName}" already exists.`);
      return;
    }
    await setDoc(docRef, { cards: [] } satisfies DeckDocument);
    newDeckInput.value = '';
    await fetchDecks(newName);
    showModal(`New deck "${newName}" created!`);
  } catch (error) {
    console.error('Error creating deck:', error);
    showModal('An error occurred while creating the deck.');
  }
}

async function init(): Promise<void> {
  try {
    await signInAnonymously(auth);
    await fetchDecks();

    addCardBtn.addEventListener('click', addCard);
    saveDeckBtn.addEventListener('click', () => void saveDeck());
    createNewDeckBtn.addEventListener('click', () => void createNewDeck());
    deleteDeckBtn.addEventListener('click', deleteDeck);
    deckListEl.addEventListener('change', () => void loadDeck(deckListEl.value));
    deckTypeToggleEl.addEventListener('click', () => {
      if (currentDeckType === 'response') {
        currentDeckType = 'call';
        deckTypeToggleEl.classList.add('call-active');
        deckTypeToggleEl.classList.remove('response-active');
      } else {
        currentDeckType = 'response';
        deckTypeToggleEl.classList.add('response-active');
        deckTypeToggleEl.classList.remove('call-active');
      }
      renderCards();
    });
  } catch (error) {
    console.error('Error initializing Deck Editor:', error);
    showModal('Could not connect to Firebase.');
  }
}

void init();
