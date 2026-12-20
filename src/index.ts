import './styles/theme.css';
import type { User } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { DEFAULT_CARDS } from './config/firebase-config';
import type { Card, UserProfile } from './types/game';
import {
  ensureAuthenticatedUser,
  fetchNameComponents,
  gamesCollectionPath,
  generateRandomUserName,
  initFirebaseServices,
  userProfilePath,
} from './utils/firebase-client';
import {
  buildGamePageUrl,
  getRequiredElement,
  getSessionActiveGameId,
  markNameConfirmedInSession,
  normalizeGameId,
  renderPromptWithAnswer,
  sanitizeGameId,
  setActiveGameId,
} from './utils/ui';

const showcaseTextEl = getRequiredElement<HTMLElement>('index-showcase-text');

const playForm = getRequiredElement<HTMLFormElement>('join-form');
const usernameInput = getRequiredElement<HTMLInputElement>('username-input');
const rerollNameBtn = getRequiredElement<HTMLButtonElement>('reroll-name-btn');
const roomInput = getRequiredElement<HTMLInputElement>('room-code-input');
const rerollBtn = getRequiredElement<HTMLButtonElement>('reroll-room-btn');
const openDisplayBtn = getRequiredElement<HTMLButtonElement>('open-display-btn');
const editDecksLink = getRequiredElement<HTMLAnchorElement>('edit-decks-link');
const deckSettingsLink = getRequiredElement<HTMLAnchorElement>('deck-settings-link');

const { auth, db } = initFirebaseServices();
let authPromise: Promise<User> | null = null;

async function ensureSignedIn(): Promise<User> {
  if (auth.currentUser) {
    return auth.currentUser;
  }
  if (!authPromise) {
    authPromise = ensureAuthenticatedUser(auth).finally(() => {
      authPromise = null;
    });
  }
  return authPromise;
}

const LOCAL_ADJ = ['silly', 'jolly', 'cozy', 'fuzzy', 'bouncy', 'merry', 'sparkly', 'frosty'];
const LOCAL_NOUN = ['penguin', 'waffle', 'mitten', 'noodle', 'reindeer', 'pickle', 'cookie', 'snowman'];

function slugifyWord(word: string): string {
  return word.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function buildRandomRoomCode(adjectives: string[], nouns: string[], withNumber = false): string {
  const adj = slugifyWord(adjectives[Math.floor(Math.random() * adjectives.length)] ?? 'jolly') || 'jolly';
  const noun = slugifyWord(nouns[Math.floor(Math.random() * nouns.length)] ?? 'penguin') || 'penguin';
  if (withNumber) {
    const num = Math.floor(10 + Math.random() * 90);
    return `${adj}-${noun}-${num}`;
  }
  return `${adj}-${noun}`;
}

function syncRoomLinks(): void {
  const gameId = sanitizeGameId(roomInput.value);
  editDecksLink.href = buildGamePageUrl('DeckEditor.html', gameId);
  deckSettingsLink.href = buildGamePageUrl('settings.html', gameId);
}

async function generateUniqueRoomCode(): Promise<string> {
  try {
    await ensureSignedIn();

    const [nameComponents, gamesSnap] = await Promise.all([
      fetchNameComponents(db),
      getDocs(collection(db, gamesCollectionPath())),
    ]);

    const existingIds = new Set(gamesSnap.docs.map((d) => d.id.toLowerCase()));
    const adjectives = nameComponents.adjectives.length > 0 ? nameComponents.adjectives : LOCAL_ADJ;
    const nouns = nameComponents.nouns.length > 0 ? nameComponents.nouns : LOCAL_NOUN;

    for (let attempt = 0; attempt < 25; attempt++) {
      const candidate = buildRandomRoomCode(adjectives, nouns, attempt >= 10);
      if (!existingIds.has(candidate.toLowerCase())) {
        return candidate;
      }
    }

    return buildRandomRoomCode(adjectives, nouns, true);
  } catch (error) {
    console.warn('Falling back to local random room code:', error);
    return buildRandomRoomCode(LOCAL_ADJ, LOCAL_NOUN, true);
  }
}

let isGenerating = false;
let roomGenerationPromise: Promise<void> | null = null;

function assignRandomRoom(): Promise<void> {
  if (isGenerating && roomGenerationPromise) return roomGenerationPromise;
  isGenerating = true;
  rerollBtn.disabled = true;
  roomGenerationPromise = (async () => {
    try {
      const code = await generateUniqueRoomCode();
      roomInput.value = code;
      syncRoomLinks();
    } finally {
      isGenerating = false;
      rerollBtn.disabled = false;
      roomGenerationPromise = null;
    }
  })();
  return roomGenerationPromise;
}

async function resolveCurrentRoomCode(): Promise<string> {
  if (!sanitizeGameId(roomInput.value) && roomGenerationPromise) {
    await roomGenerationPromise;
  }
  return normalizeGameId(roomInput.value);
}

function wireRoomLink(linkEl: HTMLAnchorElement, targetPage: string): void {
  linkEl.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      const existing = sanitizeGameId(roomInput.value);
      if (existing) {
        setActiveGameId(existing);
      }
      return;
    }
    const existing = sanitizeGameId(roomInput.value);
    if (existing) {
      setActiveGameId(existing);
      linkEl.href = buildGamePageUrl(targetPage, existing);
      return;
    }
    if (roomGenerationPromise) {
      event.preventDefault();
      void (async () => {
        const gameId = await resolveCurrentRoomCode();
        setActiveGameId(gameId);
        window.location.href = buildGamePageUrl(targetPage, gameId);
      })();
    }
  });
}

roomInput.addEventListener('input', () => {
  syncRoomLinks();
});

let isGeneratingName = false;
let nameInitPromise: Promise<void> | null = null;

function assignInitialUserName(): Promise<void> {
  if (nameInitPromise) return nameInitPromise;
  nameInitPromise = (async () => {
    rerollNameBtn.disabled = true;
    try {
      const user = await ensureSignedIn();
      const profileSnap = await getDoc(doc(db, userProfilePath(user.uid)));
      const profileData = profileSnap.exists()
        ? (profileSnap.data() as Partial<UserProfile>)
        : undefined;
      const existingName = profileData?.userName?.trim().slice(0, 60);
      if (!usernameInput.value.trim()) {
        usernameInput.value = existingName || (await generateRandomUserName(db));
      }
    } catch (error) {
      console.warn('Falling back to local random username:', error);
      if (!usernameInput.value.trim()) {
        const adj = LOCAL_ADJ[Math.floor(Math.random() * LOCAL_ADJ.length)] ?? 'Jolly';
        const noun = LOCAL_NOUN[Math.floor(Math.random() * LOCAL_NOUN.length)] ?? 'Penguin';
        usernameInput.value = `${adj[0]?.toUpperCase() ?? 'J'}${adj.slice(1)} ${noun[0]?.toUpperCase() ?? 'P'}${noun.slice(1)}`;
      }
    } finally {
      rerollNameBtn.disabled = false;
    }
  })();
  return nameInitPromise;
}

async function rerollUserName(): Promise<void> {
  if (isGeneratingName) return;
  isGeneratingName = true;
  rerollNameBtn.disabled = true;
  try {
    await ensureSignedIn();
    usernameInput.value = await generateRandomUserName(db);
  } catch (error) {
    console.warn('Could not reroll username from Firestore:', error);
  } finally {
    isGeneratingName = false;
    rerollNameBtn.disabled = false;
  }
}

async function saveUserNameBeforeJoin(): Promise<void> {
  try {
    const user = await ensureSignedIn();
    let desiredName = usernameInput.value.trim().slice(0, 60);
    if (!desiredName) {
      desiredName = await generateRandomUserName(db);
      usernameInput.value = desiredName;
    }
    await setDoc(doc(db, userProfilePath(user.uid)), { userName: desiredName }, { merge: true });
  } catch (error) {
    console.warn('Could not save username before joining:', error);
  }
}

playForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void (async () => {
    const [gameId] = await Promise.all([resolveCurrentRoomCode(), saveUserNameBeforeJoin()]);
    setActiveGameId(gameId);
    markNameConfirmedInSession();
    window.location.href = buildGamePageUrl('sender.html', gameId);
  })();
});

openDisplayBtn.addEventListener('click', () => {
  void (async () => {
    const gameId = await resolveCurrentRoomCode();
    setActiveGameId(gameId);
    window.location.href = buildGamePageUrl('receiver.html', gameId);
  })();
});

rerollNameBtn.addEventListener('click', () => {
  void rerollUserName();
});

rerollBtn.addEventListener('click', () => {
  void assignRandomRoom();
});

wireRoomLink(editDecksLink, 'DeckEditor.html');
wireRoomLink(deckSettingsLink, 'settings.html');

function startShowcaseRotation(): void {
  const callPool = DEFAULT_CARDS.filter((c): c is Card => c.type === 'call');
  const responsePool = DEFAULT_CARDS.filter((c): c is Card => c.type === 'response');
  if (callPool.length === 0 || responsePool.length === 0) return;

  let lastCallVal = '';
  let lastResponseVal = '';

  const pickNextCombo = (): { callVal: string; responseVal: string } => {
    const callCandidates = callPool.filter((c) => c.value !== lastCallVal);
    const respCandidates = responsePool.filter((c) => c.value !== lastResponseVal);
    const callList = callCandidates.length > 0 ? callCandidates : callPool;
    const respList = respCandidates.length > 0 ? respCandidates : responsePool;
    const callVal = callList[Math.floor(Math.random() * callList.length)]?.value ?? callPool[0]!.value;
    const responseVal =
      respList[Math.floor(Math.random() * respList.length)]?.value ?? responsePool[0]!.value;
    lastCallVal = callVal;
    lastResponseVal = responseVal;
    return { callVal, responseVal };
  };

  const initial = pickNextCombo();
  renderPromptWithAnswer(showcaseTextEl, initial.callVal, initial.responseVal);

  window.setInterval(() => {
    showcaseTextEl.style.opacity = '0';
    window.setTimeout(() => {
      const next = pickNextCombo();
      renderPromptWithAnswer(showcaseTextEl, next.callVal, next.responseVal);
      showcaseTextEl.style.opacity = '1';
    }, 300);
  }, 10000);
}

startShowcaseRotation();
void assignInitialUserName();

const urlGameId = sanitizeGameId(new URLSearchParams(window.location.search).get('gameId'));
const existingSessionGameId = urlGameId ?? getSessionActiveGameId();
if (existingSessionGameId) {
  roomInput.value = existingSessionGameId;
  if (urlGameId) {
    setActiveGameId(urlGameId);
  }
  syncRoomLinks();
} else {
  void assignRandomRoom();
}
