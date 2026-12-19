import './styles/theme.css';
import { signInAnonymously } from 'firebase/auth';
import { collection, getDocs } from 'firebase/firestore';
import { APP_ID } from './config/firebase-config';
import { fetchNameComponents, initFirebaseServices } from './utils/firebase-client';
import { getRequiredElement, normalizeGameId } from './utils/ui';

const playForm = getRequiredElement<HTMLFormElement>('join-form');
const roomInput = getRequiredElement<HTMLInputElement>('room-code-input');
const rerollBtn = getRequiredElement<HTMLButtonElement>('reroll-room-btn');
const openDisplayBtn = getRequiredElement<HTMLButtonElement>('open-display-btn');

const { auth, db } = initFirebaseServices();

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

async function generateUniqueRoomCode(): Promise<string> {
  try {
    if (!auth.currentUser) {
      await signInAnonymously(auth);
    }

    const [nameComponents, gamesSnap] = await Promise.all([
      fetchNameComponents(db),
      getDocs(collection(db, `/artifacts/${APP_ID}/public/data/games`)),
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
async function assignRandomRoom(): Promise<void> {
  if (isGenerating) return;
  isGenerating = true;
  rerollBtn.disabled = true;
  try {
    const code = await generateUniqueRoomCode();
    roomInput.value = code;
  } finally {
    isGenerating = false;
    rerollBtn.disabled = false;
  }
}

playForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const gameId = normalizeGameId(roomInput.value);
  window.location.href = `sender.html?gameId=${encodeURIComponent(gameId)}`;
});

openDisplayBtn.addEventListener('click', () => {
  const gameId = normalizeGameId(roomInput.value);
  window.location.href = `receiver.html?gameId=${encodeURIComponent(gameId)}`;
});

rerollBtn.addEventListener('click', () => {
  void assignRandomRoom();
});

void assignRandomRoom();
