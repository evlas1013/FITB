import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import {
  APP_ID,
  DEFAULT_CARDS,
  DEFAULT_DECK_ID,
  firebaseConfig,
} from '../config/firebase-config';
import type { Card, DeckDocument, GameDeckSettings, GameState, NameComponents } from '../types/game';
import { sanitizeGameId } from './ui';

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

export function initFirebaseServices(): FirebaseServices {
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  // Auto-detect long polling prevents Firestore WebChannel hangs on iPad/iOS Safari & strict Wi-Fi.
  const db = initializeFirestore(app, {
    experimentalAutoDetectLongPolling: true,
  });
  return { app, auth, db };
}

export function gamesCollectionPath(): string {
  return `/artifacts/${APP_ID}/public/data/games`;
}

export function gameDocPath(gameId: string): string {
  return `${gamesCollectionPath()}/${gameId}`;
}

export async function findActiveGameIdForUser(
  db: Firestore,
  userId: string
): Promise<string | null> {
  try {
    const gamesSnap = await getDocs(collection(db, gamesCollectionPath()));
    for (const gameDoc of gamesSnap.docs) {
      const data = gameDoc.data() as Partial<GameState>;
      if (data.players && Object.prototype.hasOwnProperty.call(data.players, userId)) {
        return sanitizeGameId(gameDoc.id);
      }
    }
  } catch (error) {
    console.warn('Could not look up active game for user:', error);
  }
  return null;
}

export function gameDeckSettingsPath(gameId: string): string {
  return `/artifacts/${APP_ID}/public/data/games/${gameId}/settings/decks`;
}

export function decksCollectionPath(): string {
  return `/artifacts/${APP_ID}/public/data/decks`;
}

export function userProfilePath(userId: string): string {
  return `/artifacts/${APP_ID}/users/${userId}/profile/details`;
}

export function userHandPath(userId: string): string {
  return `/artifacts/${APP_ID}/users/${userId}/playerData/hand`;
}

export function nameComponentPath(component: 'adjectives' | 'nouns'): string {
  return `/artifacts/${APP_ID}/public/data/name_components/${component}`;
}

export async function loadActiveDeckCards(
  db: Firestore,
  gameId: string
): Promise<{ callCards: Card[]; responseCards: Card[] }> {
  const settingsSnap = await getDoc(doc(db, gameDeckSettingsPath(gameId)));
  const settingsData = settingsSnap.exists()
    ? (settingsSnap.data() as Partial<GameDeckSettings>)
    : undefined;

  const callDeckIds =
    Array.isArray(settingsData?.callDecks) && settingsData.callDecks.length > 0
      ? settingsData.callDecks
      : [DEFAULT_DECK_ID];
  const responseDeckIds =
    Array.isArray(settingsData?.responseDecks) && settingsData.responseDecks.length > 0
      ? settingsData.responseDecks
      : [DEFAULT_DECK_ID];

  const uniqueDeckIds = Array.from(new Set([...callDeckIds, ...responseDeckIds]));
  const deckSnaps = await Promise.all(
    uniqueDeckIds.map((id) => getDoc(doc(db, `${decksCollectionPath()}/${id}`)))
  );

  const deckMap = new Map<string, Card[]>();
  uniqueDeckIds.forEach((id, idx) => {
    const snap = deckSnaps[idx];
    const data = snap?.exists() ? (snap.data() as Partial<DeckDocument>) : undefined;
    deckMap.set(id, Array.isArray(data?.cards) ? data.cards : []);
  });

  let callCards = callDeckIds.flatMap((id) =>
    (deckMap.get(id) ?? []).filter((c) => c.type === 'call')
  );
  let responseCards = responseDeckIds.flatMap((id) =>
    (deckMap.get(id) ?? []).filter((c) => c.type === 'response')
  );

  if (callCards.length === 0 || responseCards.length === 0) {
    const defaultRef = doc(db, `${decksCollectionPath()}/${DEFAULT_DECK_ID}`);
    let defaultCards = deckMap.get(DEFAULT_DECK_ID);
    if (!defaultCards || defaultCards.length === 0) {
      const defaultSnap = await getDoc(defaultRef);
      const defaultData = defaultSnap.exists()
        ? (defaultSnap.data() as Partial<DeckDocument>)
        : undefined;
      if (Array.isArray(defaultData?.cards) && defaultData.cards.length > 0) {
        defaultCards = defaultData.cards;
      } else {
        await setDoc(defaultRef, { cards: DEFAULT_CARDS });
        defaultCards = DEFAULT_CARDS;
      }
    }
    if (callCards.length === 0) {
      callCards = defaultCards.filter((c) => c.type === 'call');
    }
    if (responseCards.length === 0) {
      responseCards = defaultCards.filter((c) => c.type === 'response');
    }
  }

  return { callCards, responseCards };
}

export function drawRandomCard(responseCards: Card[], existingHand: Card[]): Card {
  const existingValues = new Set(existingHand.map((card) => card.value));
  const uniqueCandidates = responseCards.filter(
    (card) => card.value && !existingValues.has(card.value)
  );
  const pool = uniqueCandidates.length > 0 ? uniqueCandidates : responseCards;
  const picked = pool[Math.floor(Math.random() * pool.length)];
  if (!picked) {
    throw new Error('Cannot draw a card from an empty response deck.');
  }
  return { value: picked.value, type: picked.type === 'call' ? 'call' : 'response' };
}

export async function fetchNameComponents(
  db: Firestore
): Promise<{ adjectives: string[]; nouns: string[] }> {
  const fallbackAdjectives = [
    'Silly',
    'Whimsical',
    'Fuzzy',
    'Dancing',
    'Majestic',
    'Jolly',
    'Mysterious',
    'Giggly',
    'Sparkling',
    'Cheesy',
  ];
  const fallbackNouns = [
    'Penguin',
    'Robot',
    'Dragon',
    'Banana',
    'Waffle',
    'Unicorn',
    'Noodle',
    'Ghost',
    'Tornado',
    'Spaghetti',
  ];

  try {
    const adjectivesRef = doc(db, nameComponentPath('adjectives'));
    const nounsRef = doc(db, nameComponentPath('nouns'));
    const [adjectivesSnap, nounsSnap] = await Promise.all([
      getDoc(adjectivesRef),
      getDoc(nounsRef),
    ]);

    if (!adjectivesSnap.exists() || !nounsSnap.exists()) {
      await Promise.all([
        setDoc(adjectivesRef, { values: fallbackAdjectives }),
        setDoc(nounsRef, { values: fallbackNouns }),
      ]);
      return { adjectives: fallbackAdjectives, nouns: fallbackNouns };
    }

    const adjData = adjectivesSnap.data() as Partial<NameComponents>;
    const nounData = nounsSnap.data() as Partial<NameComponents>;
    return {
      adjectives:
        Array.isArray(adjData.values) && adjData.values.length > 0
          ? adjData.values
          : fallbackAdjectives,
      nouns:
        Array.isArray(nounData.values) && nounData.values.length > 0
          ? nounData.values
          : fallbackNouns,
    };
  } catch (error) {
    console.error('Error fetching name components:', error);
    return { adjectives: fallbackAdjectives, nouns: fallbackNouns };
  }
}

export async function generateRandomUserName(db: Firestore): Promise<string> {
  const nameComponents = await fetchNameComponents(db);
  const adj =
    nameComponents.adjectives[Math.floor(Math.random() * nameComponents.adjectives.length)] ??
    'Jolly';
  const noun =
    nameComponents.nouns[Math.floor(Math.random() * nameComponents.nouns.length)] ?? 'Penguin';
  return `${adj} ${noun}`.trim().slice(0, 60) || 'Player';
}
