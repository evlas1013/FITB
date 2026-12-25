import './styles/theme.css';
import { onAuthStateChanged } from 'firebase/auth';
import {
  arrayUnion,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  increment,
  onSnapshot,
  runTransaction,
  setDoc,
  setLogLevel,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  CAST_APP_ID,
  CAST_NAMESPACE,
  HAND_SIZE,
  NEXT_ROUND_DELAY_SECONDS,
} from './config/firebase-config';
import type {
  Card,
  GameState,
  PlayerHandDocument,
  PlayersMap,
  SubmittedCard,
  UserProfile,
} from './types/game';
import {
  buildShuffledDeckValues,
  computeNextJudgeState,
  drawCallCardWithDiscard,
  drawResponseCardsWithDiscard,
  ensureAuthenticatedUser,
  gameDocPath,
  generateRandomUserName,
  initFirebaseServices,
  loadActiveDeckCards,
  seedRoomDeckSettingsIfMissing,
  popResponseCardsFromPile,
  userHandPath,
  userProfilePath,
} from './utils/firebase-client';
import {
  buildGamePageUrl,
  clearActiveGameId,
  createCardInnerElement,
  getRequiredElement,
  getWinnerKey,
  isNameConfirmedInSession,
  launchConfetti,
  markNameConfirmedInSession,
  renderPromptWithBlanks,
  resolveActiveGameId,
  setActiveGameId,
  shuffleSubmittedCardsForRound,
} from './utils/ui';

const initialUrlParams = new URLSearchParams(window.location.search);
const isQrEntry = initialUrlParams.get('entry') === 'qr';
const initialGameResolution = resolveActiveGameId();
const castGameId = initialGameResolution.gameId;
setActiveGameId(castGameId);
if (initialGameResolution.source !== 'url' || isQrEntry) {
  const syncedUrl = new URL(window.location.href);
  syncedUrl.searchParams.set('gameId', castGameId);
  syncedUrl.searchParams.delete('entry');
  window.history.replaceState({}, '', syncedUrl.toString());
}

const { auth, db } = initFirebaseServices();
let userId: string | null = null;
let playerHand: Card[] = [];
let submittedAnswers: SubmittedCard[] = [];
let selectedCardIndex = -1;
let lastPlayedIndex = -1;
let hasSubmittedThisRound = false;
let isSubmittingCard = false;
let isRefillingHand = false;
let isRefreshingHand = false;
let isResettingRound = false;
let isSelectingWinner = false;
let nextRoundTimerId: number | null = null;
let nextRoundCountdownIntervalId: number | null = null;
let nextRoundDueAtMs: number | null = null;
let activeWinnerKey: string | null = null;
let nextRoundSecondsLeft = NEXT_ROUND_DELAY_SECONDS;
let activeRoundKey: string | null = null;
let earlyJudgingRoundKey: string | null = null;
let latestGameState: Partial<GameState> | null = null;
let currentJudgeId: string | null = null;
let listenerRetryTimerId: number | null = null;
let isGameListenersInitialized = false;
let hasJoinedRoom = false;
let activePlayersMap: PlayersMap = {};
let playerHandUnsubscribe: Unsubscribe | null = null;
let gameListenerUnsubscribe: Unsubscribe | null = null;
let castInitialized = false;
const attachedSessionIds = new Set<string>();

const brandHomeLinkEl = getRequiredElement<HTMLAnchorElement>('brand-home-link');
const deckSettingsLinkEl = getRequiredElement<HTMLAnchorElement>('deck-settings-link');
const handTitleEl = getRequiredElement<HTMLElement>('hand-title');
const roleBadgeEl = getRequiredElement<HTMLElement>('role-badge');
const gameIdDisplayEl = getRequiredElement<HTMLElement>('game-id-display');
const userIdDisplayEl = getRequiredElement<HTMLElement>('user-id-display');
const userIdInputEl = getRequiredElement<HTMLInputElement>('user-id-input');
const saveUserIdBtn = getRequiredElement<HTMLButtonElement>('save-user-id');
const usernameInputPanelEl = getRequiredElement<HTMLElement>('username-input-panel');
const callCardBoxEl = getRequiredElement<HTMLElement>('call-card-box');
const callCardPreviewEl = getRequiredElement<HTMLElement>('call-card-preview');
const modalEl = getRequiredElement<HTMLElement>('modal');
const modalMessageEl = getRequiredElement<HTMLElement>('modal-message');
const modalCloseBtn = getRequiredElement<HTMLButtonElement>('modal-close-btn');
const nameConfirmModalEl = getRequiredElement<HTMLElement>('name-confirm-modal');
const nameConfirmRoomEl = getRequiredElement<HTMLElement>('name-confirm-room');
const nameConfirmFormEl = getRequiredElement<HTMLFormElement>('name-confirm-form');
const nameConfirmInputEl = getRequiredElement<HTMLInputElement>('name-confirm-input');
const nameConfirmRerollBtn = getRequiredElement<HTMLButtonElement>('name-confirm-reroll');
const playerHandEl = getRequiredElement<HTMLElement>('player-hand');
const refreshHandBtn = getRequiredElement<HTMLButtonElement>('refresh-hand-btn');
const leaveGameBtn = getRequiredElement<HTMLButtonElement>('leave-game-btn');
const castContainerEl = getRequiredElement<HTMLElement>('cast-container');

gameIdDisplayEl.textContent = `Room: ${castGameId}`;
brandHomeLinkEl.href = buildGamePageUrl('index.html', castGameId);
deckSettingsLinkEl.href = buildGamePageUrl('settings.html', castGameId);

function showModal(message: string): void {
  modalMessageEl.textContent = message;
  modalEl.classList.remove('hidden');
}

modalCloseBtn.addEventListener('click', () => {
  modalEl.classList.add('hidden');
});

let castSyncRetryTimerIds: number[] = [];
let castGameConfirmed = false;

function clearCastSyncRetries(): void {
  castSyncRetryTimerIds.forEach((id) => window.clearTimeout(id));
  castSyncRetryTimerIds = [];
}

function sendSyncGameMessage(session: CastSession): void {
  session
    .sendMessage(CAST_NAMESPACE, {
      type: 'SYNC_GAME',
      gameId: castGameId,
      senderUserId: userId,
    })
    .then(() => {
      console.log(`Sent SYNC_GAME "${castGameId}" to Cast receiver.`);
    })
    .catch((err: unknown) => {
      console.warn('Could not send SYNC_GAME message to Cast receiver:', err);
    });
}

function syncGameWithCastSession(session: CastSession | null): void {
  if (!session) return;

  const sessionId = session.getSessionId ? session.getSessionId() : null;
  if (sessionId && !attachedSessionIds.has(sessionId)) {
    attachedSessionIds.add(sessionId);
    session.addMessageListener(CAST_NAMESPACE, (_namespace, rawData) => {
      try {
        const data = (typeof rawData === 'string' ? JSON.parse(rawData) : rawData) as {
          type?: string;
          gameId?: string;
        };
        console.log('Received message from Cast receiver:', data);

        if (data.type === 'GAME_SYNCED' && data.gameId === castGameId) {
          castGameConfirmed = true;
          clearCastSyncRetries();
          return;
        }

        if (
          (data.type === 'RECEIVER_STATE' || data.type === 'GAME_SYNCED') &&
          data.gameId !== castGameId
        ) {
          castGameConfirmed = false;
          sendSyncGameMessage(session);
        }
      } catch (err) {
        console.warn('Error parsing Cast receiver message:', err);
      }
    });
  }

  castGameConfirmed = false;
  clearCastSyncRetries();
  sendSyncGameMessage(session);

  // Retry shortly after startup in case the Chromecast receiver was still booting.
  [800, 2000, 4000].forEach((delayMs) => {
    const timerId = window.setTimeout(() => {
      if (!castGameConfirmed) {
        sendSyncGameMessage(session);
      }
    }, delayMs);
    castSyncRetryTimerIds.push(timerId);
  });
}

function initializeCastApi(): void {
  if (castInitialized) return;
  const castFramework = window.cast?.framework;
  const chromeCast = window.chrome?.cast;
  if (
    !castFramework?.CastContext ||
    !castFramework.CastState ||
    !castFramework.CastContextEventType ||
    !castFramework.SessionState ||
    !chromeCast
  ) {
    return;
  }

  castInitialized = true;
  const castContext = castFramework.CastContext.getInstance();

  castContext.setOptions({
    receiverApplicationId: CAST_APP_ID,
    autoJoinPolicy: chromeCast.AutoJoinPolicy.ORIGIN_SCOPED,
    androidReceiverCompatible: false,
  });

  const noDevicesState = castFramework.CastState.NO_DEVICES_AVAILABLE;
  const updateCastVisibility = (castState: string): void => {
    if (castState === noDevicesState) {
      castContainerEl.classList.add('no-devices');
    } else {
      castContainerEl.classList.remove('no-devices');
    }
  };

  updateCastVisibility(castContext.getCastState());

  castContext.addEventListener(
    castFramework.CastContextEventType.CAST_STATE_CHANGED,
    (event) => {
      updateCastVisibility(event.castState);
    }
  );

  const sessionStarted = castFramework.SessionState.SESSION_STARTED;
  const sessionResumed = castFramework.SessionState.SESSION_RESUMED;
  const sessionEnded = castFramework.SessionState.SESSION_ENDED;

  castContext.addEventListener(
    castFramework.CastContextEventType.SESSION_STATE_CHANGED,
    (event) => {
      const castLauncherEl = document.querySelector('google-cast-launcher');
      if (event.sessionState === sessionStarted || event.sessionState === sessionResumed) {
        castLauncherEl?.classList.add('connected');
        syncGameWithCastSession(castContext.getCurrentSession());
      } else if (event.sessionState === sessionEnded) {
        castLauncherEl?.classList.remove('connected');
        castGameConfirmed = false;
        clearCastSyncRetries();
      }
    }
  );

  const activeSession = castContext.getCurrentSession();
  if (activeSession) {
    syncGameWithCastSession(activeSession);
  }
}

function setupCastBootstrap(): void {
  if (window.__castApiState?.ready) {
    if (window.__castApiState.available) {
      initializeCastApi();
    }
    return;
  }

  window.addEventListener(
    'gcast-api-ready',
    (event) => {
      const customEvent = event as CustomEvent<{ isAvailable?: boolean }>;
      if (customEvent.detail?.isAvailable) {
        initializeCastApi();
      }
    },
    { once: true }
  );
}

function setRoleBadge(label: string, variant: 'pill-teal' | 'pill-gold' | 'pill-coral'): void {
  roleBadgeEl.className = `pill ${variant}`;
  roleBadgeEl.textContent = label;
}

function clearNextRoundTimers(): void {
  if (nextRoundTimerId !== null) {
    window.clearTimeout(nextRoundTimerId);
    nextRoundTimerId = null;
  }
  if (nextRoundCountdownIntervalId !== null) {
    window.clearInterval(nextRoundCountdownIntervalId);
    nextRoundCountdownIntervalId = null;
  }
  nextRoundDueAtMs = null;
  activeWinnerKey = null;
  nextRoundSecondsLeft = NEXT_ROUND_DELAY_SECONDS;
}

function updateSenderCountdownText(): void {
  const countdownEl = document.getElementById('next-round-countdown');
  if (!countdownEl) return;
  countdownEl.textContent =
    nextRoundSecondsLeft > 0
      ? `Next round starting in ${nextRoundSecondsLeft}...`
      : 'Starting next round...';
}

function startNextRoundCountdown(winnerKey: string, shouldAutoAdvance: boolean): void {
  if (activeWinnerKey === winnerKey) {
    if (shouldAutoAdvance && nextRoundDueAtMs !== null && Date.now() >= nextRoundDueAtMs) {
      void resetGame();
    } else {
      updateSenderCountdownText();
    }
    return;
  }

  clearNextRoundTimers();
  activeWinnerKey = winnerKey;
  nextRoundDueAtMs = Date.now() + NEXT_ROUND_DELAY_SECONDS * 1000;
  nextRoundSecondsLeft = NEXT_ROUND_DELAY_SECONDS;
  updateSenderCountdownText();
  launchConfetti(22);

  nextRoundCountdownIntervalId = window.setInterval(() => {
    const remainingMs = nextRoundDueAtMs ? nextRoundDueAtMs - Date.now() : 0;
    nextRoundSecondsLeft = Math.max(0, Math.ceil(remainingMs / 1000));
    updateSenderCountdownText();
    if (nextRoundSecondsLeft <= 0) {
      if (nextRoundCountdownIntervalId !== null) {
        window.clearInterval(nextRoundCountdownIntervalId);
        nextRoundCountdownIntervalId = null;
      }
      if (shouldAutoAdvance) {
        void resetGame();
      }
    }
  }, 500);

  if (shouldAutoAdvance) {
    nextRoundTimerId = window.setTimeout(() => {
      nextRoundTimerId = null;
      void resetGame();
    }, NEXT_ROUND_DELAY_SECONDS * 1000);
  }
}

function setRefreshHandVisible(visible: boolean): void {
  refreshHandBtn.classList.toggle('hidden', !visible);
}

function renderPlayerHand(hand: Card[]): void {
  if (hasSubmittedThisRound || userId === currentJudgeId) {
    setRefreshHandVisible(false);
    return;
  }
  setRoleBadge('Player', 'pill-teal');
  setRefreshHandVisible(hand.length > 0);
  handTitleEl.textContent = 'Pick Your Best Card';
  playerHandEl.textContent = '';
  selectedCardIndex = -1;

  if (hand.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'card-placeholder';
    emptyEl.textContent = 'Your hand is empty — dealing new cards...';
    playerHandEl.appendChild(emptyEl);
    return;
  }

  hand.forEach((card, index) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'card-playing';
    cardEl.dataset.index = String(index);
    cardEl.style.animationDelay = `${index * 0.05}s`;
    cardEl.appendChild(createCardInnerElement(card.value));
    playerHandEl.appendChild(cardEl);

    cardEl.addEventListener('click', () => {
      const clickedIndex = Number.parseInt(cardEl.dataset.index ?? '-1', 10);
      if (clickedIndex === selectedCardIndex) {
        void playCard(clickedIndex);
      } else {
        playerHandEl.querySelector('.card-playing.selected')?.classList.remove('selected');
        cardEl.classList.add('selected');
        selectedCardIndex = clickedIndex;
      }
    });
  });
}

function renderWaitingForJudgeView(submittedCard: SubmittedCard | null, judgeName: string): void {
  const displayJudge = judgeName || 'the Judge';
  setRoleBadge('Submitted', 'pill-coral');
  setRefreshHandVisible(false);
  handTitleEl.textContent = `Waiting for ${displayJudge} to pick a winner...`;
  playerHandEl.textContent = '';
  selectedCardIndex = -1;

  const wrapper = document.createElement('div');
  wrapper.className = 'col-span-full flex flex-col items-center text-center py-4 gap-4 w-full';

  const statusEl = document.createElement('p');
  statusEl.className = 'text-lg font-semibold text-teal-200';
  statusEl.textContent = 'Your card is locked in!';
  wrapper.appendChild(statusEl);

  if (submittedCard?.value) {
    const cardBox = document.createElement('div');
    cardBox.className = 'card-playing card-static mx-auto';
    cardBox.style.maxWidth = '210px';
    cardBox.style.borderColor = '#14b8a6';
    cardBox.appendChild(createCardInnerElement(submittedCard.value));
    wrapper.appendChild(cardBox);
  }

  const hintEl = document.createElement('p');
  hintEl.className = 'text-sm italic text-slate-300';
  hintEl.textContent = `Hang tight while ${displayJudge} picks the funniest answer.`;
  wrapper.appendChild(hintEl);

  playerHandEl.appendChild(wrapper);
}

function getRoundKey(judgeId: string | null | undefined, callCardValue: string | null | undefined): string {
  return `${judgeId ?? ''}|${callCardValue ?? ''}`;
}

function getNonJudgePlayerIds(players: PlayersMap, judgeId: string | null): string[] {
  return Object.keys(players).filter((id) => id !== judgeId);
}

function haveAllPlayersSubmitted(
  players: PlayersMap,
  cardsInPlay: SubmittedCard[],
  judgeId: string | null
): boolean {
  const nonJudgeIds = getNonJudgePlayerIds(players, judgeId);
  if (nonJudgeIds.length === 0) return false;
  const submittedByIds = new Set(cardsInPlay.map((card) => card.submittedBy));
  return nonJudgeIds.every((id) => submittedByIds.has(id));
}

function renderJudgeView(gameState: Partial<GameState>): void {
  setRoleBadge('👑 Judge', 'pill-gold');
  setRefreshHandVisible(false);
  handTitleEl.textContent = 'Crown the Winning Card';
  playerHandEl.textContent = '';
  selectedCardIndex = -1;

  const players = gameState.players ?? {};
  const cardsInPlay = Array.isArray(gameState.cardsInPlay) ? gameState.cardsInPlay : [];
  submittedAnswers = cardsInPlay;

  const nonJudgeIds = getNonJudgePlayerIds(players, currentJudgeId);
  const submittedByIds = new Set(cardsInPlay.map((card) => card.submittedBy));
  const pendingCount = nonJudgeIds.filter((id) => !submittedByIds.has(id)).length;
  const allSubmitted = haveAllPlayersSubmitted(players, cardsInPlay, currentJudgeId);
  const roundKey = getRoundKey(currentJudgeId, gameState.currentCallCard?.value);
  const receiverUnlocked = Boolean(gameState.earlyJudgingUnlocked);
  const earlyUnlocked =
    receiverUnlocked && cardsInPlay.length > 0 && earlyJudgingRoundKey === roundKey;

  if (allSubmitted || earlyUnlocked) {
    submittedAnswers = shuffleSubmittedCardsForRound(cardsInPlay, roundKey);
    submittedAnswers.forEach((card, index) => {
      const cardEl = document.createElement('div');
      cardEl.className = 'card-playing judge-mode';
      cardEl.dataset.index = String(index);
      cardEl.style.animationDelay = `${index * 0.06}s`;
      cardEl.appendChild(createCardInnerElement(card.value));
      playerHandEl.appendChild(cardEl);

      cardEl.addEventListener('click', () => {
        const clickedIndex = Number.parseInt(cardEl.dataset.index ?? '-1', 10);
        if (clickedIndex === selectedCardIndex) {
          void selectWinningCard(clickedIndex);
        } else {
          playerHandEl.querySelector('.card-playing.selected')?.classList.remove('selected');
          cardEl.classList.add('selected');
          selectedCardIndex = clickedIndex;
        }
      });
    });
    return;
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'col-span-full flex flex-col items-center text-center py-2 gap-4 w-full';

  const placeholder = document.createElement('div');
  placeholder.className = 'card-placeholder';
  placeholder.textContent =
    nonJudgeIds.length === 0
      ? 'Invite friends to join this room code!'
      : `Waiting for ${pendingCount} more answer(s)...`;
  wrapper.appendChild(placeholder);

  if (nonJudgeIds.length > 0 && receiverUnlocked) {
    const earlyPanel = document.createElement('div');
    earlyPanel.className = 'flex flex-col items-center gap-2';

    if (cardsInPlay.length === 0) {
      const earlyHint = document.createElement('p');
      earlyHint.className = 'text-xs text-slate-300';
      earlyHint.textContent = 'Timer expired — waiting for at least 1 card to judge.';
      earlyPanel.appendChild(earlyHint);
    } else {
      const earlyBtn = document.createElement('button');
      earlyBtn.id = 'start-judging-early-btn';
      earlyBtn.type = 'button';
      earlyBtn.className = 'btn-3d btn-gold btn-sm';
      earlyBtn.textContent = `Start Judging Now (${cardsInPlay.length} card${cardsInPlay.length === 1 ? '' : 's'})`;
      earlyBtn.addEventListener('click', () => {
        earlyJudgingRoundKey = roundKey;
        renderJudgeView(latestGameState ?? gameState);
      });
      earlyPanel.appendChild(earlyBtn);
    }

    wrapper.appendChild(earlyPanel);
  }

  playerHandEl.appendChild(wrapper);
}

function renderWinnerView(winningCard: SubmittedCard, players: PlayersMap): void {
  const winnerUserName = players[winningCard.submittedBy]?.userName || 'Unknown Player';
  const isJudge = userId === currentJudgeId;

  setRoleBadge('🏆 Winner', 'pill-gold');
  setRefreshHandVisible(false);
  handTitleEl.textContent = isJudge ? 'Round Winner!' : `${winnerUserName} wins the round!`;
  playerHandEl.textContent = '';

  const wrapper = document.createElement('div');
  wrapper.className = 'col-span-full flex flex-col items-center text-center py-4 gap-4 w-full';

  const label = document.createElement('p');
  label.className = 'text-xl font-bold font-display text-amber-300';
  label.textContent = 'Winning Card';
  wrapper.appendChild(label);

  const cardBox = document.createElement('div');
  cardBox.className = 'card-playing card-static winner-card-highlight mx-auto';
  cardBox.appendChild(createCardInnerElement(winningCard.value));
  wrapper.appendChild(cardBox);

  const submittedByEl = document.createElement('p');
  submittedByEl.className = 'text-lg font-semibold text-white';
  submittedByEl.textContent = `Played by ${winnerUserName}`;
  wrapper.appendChild(submittedByEl);

  const countdownEl = document.createElement('p');
  countdownEl.id = 'next-round-countdown';
  countdownEl.className = 'pill pill-coral text-sm';
  countdownEl.textContent =
    nextRoundSecondsLeft > 0
      ? `Next round starting in ${nextRoundSecondsLeft}...`
      : 'Starting next round...';
  wrapper.appendChild(countdownEl);

  playerHandEl.appendChild(wrapper);
}

function setupGameListeners(): void {
  if (listenerRetryTimerId !== null) {
    window.clearTimeout(listenerRetryTimerId);
    listenerRetryTimerId = null;
  }
  gameListenerUnsubscribe?.();
  gameListenerUnsubscribe = null;
  playerHandUnsubscribe?.();
  playerHandUnsubscribe = null;
  isGameListenersInitialized = true;

  const disconnectAsRemoved = (title: string, message: string): void => {
    hasJoinedRoom = false;
    clearNextRoundTimers();
    gameListenerUnsubscribe?.();
    gameListenerUnsubscribe = null;
    playerHandUnsubscribe?.();
    playerHandUnsubscribe = null;
    clearActiveGameId();
    setRefreshHandVisible(false);
    callCardBoxEl.classList.add('hidden');
    handTitleEl.textContent = title;
    playerHandEl.textContent = '';
    const placeholder = document.createElement('div');
    placeholder.className = 'card-placeholder';
    placeholder.textContent = message;
    playerHandEl.appendChild(placeholder);
    showModal(message);
  };

  const castGameStateRef = doc(db, gameDocPath(castGameId));
  gameListenerUnsubscribe = onSnapshot(
    castGameStateRef,
    (docSnap) => {
      if (!docSnap.exists()) {
        if (hasJoinedRoom) {
          disconnectAsRemoved('Game Reset', 'The game was reset. Rejoin to play again.');
          return;
        }
        callCardBoxEl.classList.add('hidden');
        handTitleEl.textContent = 'Waiting for Game...';
        playerHandEl.textContent = '';
        const placeholder = document.createElement('div');
        placeholder.className = 'card-placeholder';
        placeholder.textContent = 'Game room not found yet.';
        playerHandEl.appendChild(placeholder);
        return;
      }

      const data = docSnap.data() as Partial<GameState>;
      latestGameState = data;
      const players: PlayersMap = data.players ?? {};
      activePlayersMap = players;

      if (hasJoinedRoom && userId && !players[userId]) {
        disconnectAsRemoved('Removed from Room', 'You were removed from this room.');
        return;
      }
      const winningCard = data.winningCard ?? null;
      const currentCallCard = data.currentCallCard ?? null;
      currentJudgeId = data.currentJudgeId ?? null;

      if (currentCallCard?.value) {
        callCardBoxEl.classList.remove('hidden');
        renderPromptWithBlanks(callCardPreviewEl, currentCallCard.value);
      } else {
        callCardBoxEl.classList.add('hidden');
      }

      if (winningCard) {
        activeRoundKey = null;
        earlyJudgingRoundKey = null;
        playerHandUnsubscribe?.();
        playerHandUnsubscribe = null;

        const winnerKey = getWinnerKey(winningCard.submittedBy, winningCard.value, currentJudgeId);
        renderWinnerView(winningCard, players);
        startNextRoundCountdown(winnerKey, userId === currentJudgeId);
        return;
      }

      clearNextRoundTimers();

      const nextRoundKey = getRoundKey(currentJudgeId, currentCallCard?.value);
      if (nextRoundKey !== activeRoundKey) {
        activeRoundKey = nextRoundKey;
        earlyJudgingRoundKey = null;
      }

      if (userId === currentJudgeId) {
        hasSubmittedThisRound = false;
        playerHandUnsubscribe?.();
        playerHandUnsubscribe = null;
        renderJudgeView(data);
        return;
      }

      const cardsInPlay = Array.isArray(data.cardsInPlay) ? data.cardsInPlay : [];
      const mySubmittedCard = cardsInPlay.find((card) => card.submittedBy === userId) ?? null;

      if (mySubmittedCard) {
        hasSubmittedThisRound = true;
        playerHandUnsubscribe?.();
        playerHandUnsubscribe = null;
        const judgeName = (currentJudgeId && players[currentJudgeId]?.userName) || 'the Judge';
        renderWaitingForJudgeView(mySubmittedCard, judgeName);
        return;
      }

      hasSubmittedThisRound = false;
      if (!playerHandUnsubscribe && userId) {
        const playerDocRef = doc(db, userHandPath(userId));
        playerHandUnsubscribe = onSnapshot(
          playerDocRef,
          (handSnap) => {
            if (hasSubmittedThisRound || userId === currentJudgeId) {
              return;
            }
            if (handSnap.exists()) {
              const handData = handSnap.data() as Partial<PlayerHandDocument>;
              const currentHand = Array.isArray(handData.hand) ? handData.hand : [];
              playerHand = currentHand;
              if (currentHand.length < HAND_SIZE) {
                void refillHandToFive();
              } else {
                renderPlayerHand(playerHand);
              }
            } else {
              void refillHandToFive();
            }
          },
          (handErr) => {
            console.error('Error listening to player hand:', handErr);
            playerHandUnsubscribe = null;
            void refillHandToFive();
          }
        );
      } else if (playerHand.length < HAND_SIZE) {
        void refillHandToFive();
      } else {
        renderPlayerHand(playerHand);
      }
    },
    (err) => {
      console.error('Error listening to game state:', err);
      if (listenerRetryTimerId !== null) {
        window.clearTimeout(listenerRetryTimerId);
      }
      listenerRetryTimerId = window.setTimeout(() => {
        listenerRetryTimerId = null;
        if (userId) {
          setupGameListeners();
        }
      }, 2000);
    }
  );
}

async function playCard(indexToPlay: number): Promise<void> {
  if (!userId) {
    showModal('Please wait for authentication to complete.');
    return;
  }
  if (userId === currentJudgeId) {
    showModal('You are the judge this round.');
    return;
  }
  if (hasSubmittedThisRound || isSubmittingCard) {
    return;
  }
  if (indexToPlay < 0 || !playerHand[indexToPlay]) {
    showModal('No card selected. Please tap a card to play it.');
    return;
  }

  isSubmittingCard = true;
  hasSubmittedThisRound = true;
  let didAddCardToGame = false;

  try {
    const playerDocRef = doc(db, userHandPath(userId));
    const castGameStateRef = doc(db, gameDocPath(castGameId));
    const { responseCards } = await loadActiveDeckCards(db, castGameId);
    if (responseCards.length === 0) {
      hasSubmittedThisRound = false;
      showModal('The response card deck is empty! Please add cards in the Deck Editor.');
      return;
    }

    const activeUserId = userId;
    const txResult = await runTransaction(db, async (tx) => {
      const [gameSnap, handSnap] = await Promise.all([
        tx.get(castGameStateRef),
        tx.get(playerDocRef),
      ]);

      if (!gameSnap.exists()) {
        return { status: 'error' as const, message: 'Game room no longer exists.' };
      }
      if (!handSnap.exists()) {
        return { status: 'error' as const, message: 'Your hand is empty. Please refresh the page.' };
      }

      const gameData = gameSnap.data() as Partial<GameState>;
      if (gameData.currentJudgeId === activeUserId) {
        return { status: 'error' as const, message: 'You are the judge this round.' };
      }
      if (gameData.winningCard) {
        return { status: 'error' as const, message: 'This round already has a winner.' };
      }

      const existingCardsInPlay = Array.isArray(gameData.cardsInPlay)
        ? gameData.cardsInPlay
        : [];
      if (existingCardsInPlay.some((c) => c.submittedBy === activeUserId)) {
        return { status: 'already_submitted' as const };
      }

      const handData = handSnap.data() as Partial<PlayerHandDocument>;
      const hand = Array.isArray(handData.hand) ? [...handData.hand] : [];
      const cardToPlay = hand[indexToPlay];
      if (!cardToPlay) {
        return { status: 'error' as const, message: 'That card is no longer in your hand.' };
      }

      const submittedCard: SubmittedCard = {
        value: cardToPlay.value,
        type: cardToPlay.type,
        submittedBy: activeUserId,
      };

      hand.splice(indexToPlay, 1);

      const existingPile = Array.isArray(gameData.ResponseDraw)
        ? gameData.ResponseDraw
        : Array.isArray(gameData.responseDeck)
          ? gameData.responseDeck
          : [];
      const remainingHandValues = new Set(hand.map((c) => c.value));
      const { drawn, remainingPile } = popResponseCardsFromPile(
        existingPile,
        responseCards,
        1,
        remainingHandValues
      );

      const replacement = drawn[0];
      if (replacement) {
        hand.splice(indexToPlay, 0, replacement);
      }

      tx.update(castGameStateRef, {
        cardsInPlay: [...existingCardsInPlay, submittedCard],
        ResponseDraw: remainingPile,
      });
      tx.set(playerDocRef, { hand });

      return { status: 'ok' as const, submittedCard, nextHand: hand };
    });

    if (txResult.status === 'error') {
      hasSubmittedThisRound = false;
      showModal(txResult.message);
      renderPlayerHand(playerHand);
      return;
    }

    if (txResult.status === 'already_submitted') {
      return;
    }

    didAddCardToGame = true;
    playerHandUnsubscribe?.();
    playerHandUnsubscribe = null;

    lastPlayedIndex = -1;
    playerHand = txResult.nextHand;
    selectedCardIndex = -1;
    const judgeName = (currentJudgeId && activePlayersMap[currentJudgeId]?.userName) || 'the Judge';
    renderWaitingForJudgeView(txResult.submittedCard, judgeName);
  } catch (error) {
    console.error('Error playing card:', error);
    if (!didAddCardToGame) {
      hasSubmittedThisRound = false;
      showModal('Failed to submit your card. Please try again.');
      renderPlayerHand(playerHand);
    }
  } finally {
    isSubmittingCard = false;
  }
}

async function selectWinningCard(index: number): Promise<void> {
  if (!userId || userId !== currentJudgeId || isSelectingWinner) {
    return;
  }
  const winnerCard = submittedAnswers[index];
  if (!winnerCard) {
    console.error('No winning card found at index:', index);
    return;
  }
  isSelectingWinner = true;
  try {
    const castGameStateRef = doc(db, gameDocPath(castGameId));
    const latestSnap = await getDoc(castGameStateRef);
    if (!latestSnap.exists()) return;

    const latestData = latestSnap.data() as Partial<GameState>;
    const latestPlayers = latestData.players ?? {};
    const latestCardsInPlay = Array.isArray(latestData.cardsInPlay) ? latestData.cardsInPlay : [];

    if (latestData.currentJudgeId !== userId || latestData.winningCard) {
      return;
    }

    const allSubmitted = haveAllPlayersSubmitted(
      latestPlayers,
      latestCardsInPlay,
      latestData.currentJudgeId ?? null
    );
    const earlyOverrideAllowed =
      latestCardsInPlay.length > 0 && Boolean(latestData.earlyJudgingUnlocked);

    if (!allSubmitted && !earlyOverrideAllowed) {
      showModal('Waiting for all players to submit their cards before picking a winner.');
      return;
    }

    const updates: Record<string, unknown> = { winningCard: winnerCard };
    if (winnerCard.submittedBy && latestPlayers[winnerCard.submittedBy]) {
      updates[`players.${winnerCard.submittedBy}.score`] = increment(1);
    }
    await updateDoc(castGameStateRef, updates);
  } catch (error) {
    console.error('Error selecting winning card:', error);
    showModal('Failed to record the winning card.');
  } finally {
    isSelectingWinner = false;
  }
}

async function resetGame(): Promise<void> {
  if (!userId || isResettingRound) {
    return;
  }
  isResettingRound = true;
  try {
    const castGameStateRef = doc(db, gameDocPath(castGameId));
    const gameStateSnap = await getDoc(castGameStateRef);

    if (!gameStateSnap.exists()) return;
    const gameData = gameStateSnap.data() as Partial<GameState>;
    if (!gameData.winningCard) return;

    const players = gameData.players ?? {};
    const prevJudgeId = gameData.currentJudgeId ?? null;
    const { nextJudgeId, nextJudgeQueue } = computeNextJudgeState(
      players,
      gameData.judgeQueue,
      prevJudgeId
    );

    const { callCards, responseCards } = await loadActiveDeckCards(db, castGameId);
    if (callCards.length === 0 || responseCards.length === 0) {
      showModal('Active deck is empty. Please add cards in the Deck Editor.');
      return;
    }

    await drawCallCardWithDiscard(db, castGameId, callCards, {
      cardsInPlay: [],
      currentJudgeId: nextJudgeId,
      judgeQueue: nextJudgeQueue,
      winningCard: null,
      earlyJudgingUnlocked: false,
    });
  } catch (error) {
    console.error('Error starting next round:', error);
    showModal('An error occurred while starting the next round.');
  } finally {
    isResettingRound = false;
  }
}

async function refillHandToFive(): Promise<void> {
  if (!userId || isRefillingHand || hasSubmittedThisRound || userId === currentJudgeId) {
    return;
  }
  isRefillingHand = true;
  const playerDocRef = doc(db, userHandPath(userId));
  try {
    const handSnap = await getDoc(playerDocRef);
    const handData = handSnap.exists()
      ? (handSnap.data() as Partial<PlayerHandDocument>)
      : undefined;
    const hand: Card[] = Array.isArray(handData?.hand) ? [...handData.hand] : [];

    if (hand.length >= HAND_SIZE) {
      playerHand = hand;
      if (!hasSubmittedThisRound && userId !== currentJudgeId) {
        renderPlayerHand(playerHand);
      }
      return;
    }

    const { responseCards } = await loadActiveDeckCards(db, castGameId);
    if (responseCards.length === 0) {
      showModal('The response card deck is empty! Please add cards in the Deck Editor.');
      return;
    }

    const needed = HAND_SIZE - hand.length;
    const drawnCards = await drawResponseCardsWithDiscard(
      db,
      castGameId,
      responseCards,
      needed,
      hand
    );
    for (const newCard of drawnCards) {
      if (lastPlayedIndex >= 0 && lastPlayedIndex <= hand.length) {
        hand.splice(lastPlayedIndex, 0, newCard);
        lastPlayedIndex = -1;
      } else {
        hand.push(newCard);
      }
    }

    await setDoc(playerDocRef, { hand });
    playerHand = hand;
    if (!hasSubmittedThisRound && userId !== currentJudgeId) {
      renderPlayerHand(playerHand);
    }
  } catch (error) {
    console.error('Error refilling hand:', error);
    showModal('An error occurred while dealing cards.');
  } finally {
    isRefillingHand = false;
  }
}

async function refreshHand(): Promise<void> {
  if (
    !userId ||
    isRefreshingHand ||
    isSubmittingCard ||
    isRefillingHand ||
    hasSubmittedThisRound ||
    userId === currentJudgeId
  ) {
    return;
  }

  isRefreshingHand = true;
  refreshHandBtn.disabled = true;
  refreshHandBtn.textContent = 'Shuffling...';

  try {
    const { responseCards } = await loadActiveDeckCards(db, castGameId);
    if (responseCards.length === 0) {
      showModal('The response card deck is empty! Please add cards in the Deck Editor.');
      return;
    }

    const newHand = await drawResponseCardsWithDiscard(
      db,
      castGameId,
      responseCards,
      HAND_SIZE,
      playerHand
    );

    selectedCardIndex = -1;
    lastPlayedIndex = -1;
    await setDoc(doc(db, userHandPath(userId)), { hand: newHand });
    playerHand = newHand;
    if (!hasSubmittedThisRound && userId !== currentJudgeId) {
      renderPlayerHand(playerHand);
    }
  } catch (error) {
    console.error('Error refreshing hand:', error);
    showModal('Could not refresh your hand. Please try again.');
  } finally {
    isRefreshingHand = false;
    refreshHandBtn.disabled = false;
    refreshHandBtn.textContent = 'Refresh Hand';
  }
}

async function saveUserName(): Promise<void> {
  if (!userId) return;
  const userName = userIdInputEl.value.trim().slice(0, 60);
  if (!userName) {
    showModal('Please enter a username.');
    return;
  }
  try {
    await setDoc(doc(db, userProfilePath(userId)), { userName }, { merge: true });
    userIdDisplayEl.textContent = userName;
    await updateDoc(doc(db, gameDocPath(castGameId)), {
      [`players.${userId}.userName`]: userName,
    });
    toggleUsernamePanel(false);
  } catch (error) {
    console.error('Error saving username:', error);
    showModal('Could not save username. Please try again.');
  }
}

async function leaveGame(): Promise<void> {
  if (!userId) {
    showModal('Error: User not authenticated.');
    return;
  }
  try {
    clearNextRoundTimers();
    gameListenerUnsubscribe?.();
    gameListenerUnsubscribe = null;
    playerHandUnsubscribe?.();
    playerHandUnsubscribe = null;

    const castGameStateRef = doc(db, gameDocPath(castGameId));
    const gameStateSnap = await getDoc(castGameStateRef);
    if (gameStateSnap.exists()) {
      const data = gameStateSnap.data() as Partial<GameState>;
      const players = data.players ?? {};
      const remainingIds = Object.keys(players).filter((id) => id !== userId);
      if (remainingIds.length === 0) {
        await deleteDoc(castGameStateRef);
      } else {
        const updates: Record<string, unknown> = {
          [`players.${userId}`]: deleteField(),
        };
        if (data.currentJudgeId === userId) {
          const { nextJudgeId, nextJudgeQueue } = computeNextJudgeState(
            players,
            data.judgeQueue,
            userId,
            [userId]
          );
          updates.currentJudgeId = nextJudgeId;
          updates.judgeQueue = nextJudgeQueue;
        } else if (Array.isArray(data.judgeQueue)) {
          updates.judgeQueue = data.judgeQueue.filter((id) => id !== userId);
        }
        await updateDoc(castGameStateRef, updates);
      }
    }

    clearActiveGameId();
    showModal('You left the game. Heading back home...');
    window.setTimeout(() => {
      window.location.href = 'index.html';
    }, 1200);
  } catch (error) {
    console.error('Error leaving game:', error);
    showModal('An error occurred while leaving the game.');
  }
}

function promptNameConfirmation(initialName: string): Promise<string> {
  return new Promise((resolve) => {
    nameConfirmRoomEl.textContent = `Joining Room: ${castGameId}`;
    nameConfirmInputEl.value = initialName;
    nameConfirmModalEl.classList.remove('hidden');
    nameConfirmInputEl.focus();
    nameConfirmInputEl.select();

    let isRerolling = false;
    const handleReroll = async (): Promise<void> => {
      if (isRerolling) return;
      isRerolling = true;
      nameConfirmRerollBtn.disabled = true;
      try {
        nameConfirmInputEl.value = await generateRandomUserName(db);
      } finally {
        isRerolling = false;
        nameConfirmRerollBtn.disabled = false;
      }
    };

    const handleSubmit = async (event: Event): Promise<void> => {
      event.preventDefault();
      let finalName = nameConfirmInputEl.value.trim().slice(0, 60);
      if (!finalName) {
        finalName = await generateRandomUserName(db);
      }
      nameConfirmRerollBtn.removeEventListener('click', onRerollClick);
      nameConfirmFormEl.removeEventListener('submit', onFormSubmit);
      nameConfirmModalEl.classList.add('hidden');
      resolve(finalName);
    };

    const onRerollClick = (): void => {
      void handleReroll();
    };
    const onFormSubmit = (event: Event): void => {
      void handleSubmit(event);
    };

    nameConfirmRerollBtn.addEventListener('click', onRerollClick);
    nameConfirmFormEl.addEventListener('submit', onFormSubmit);
  });
}

function toggleUsernamePanel(forceOpen?: boolean): void {
  const isClosed = usernameInputPanelEl.classList.contains('hidden');
  const shouldOpen = forceOpen ?? isClosed;
  if (shouldOpen) {
    usernameInputPanelEl.classList.remove('hidden');
    userIdInputEl.focus();
  } else {
    usernameInputPanelEl.classList.add('hidden');
  }
}

function initializeGame(): void {
  setLogLevel('error');
  userIdDisplayEl.addEventListener('click', () => toggleUsernamePanel());
  saveUserIdBtn.addEventListener('click', () => void saveUserName());
  refreshHandBtn.addEventListener('click', () => void refreshHand());
  leaveGameBtn.addEventListener('click', () => void leaveGame());
  userIdInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      void saveUserName();
    }
  });

  // Re-attach live Firestore listeners when a mobile tab wakes up or regains network.
  const resumeLiveListeners = (): void => {
    if (!userId || !isGameListenersInitialized) return;
    if (document.visibilityState === 'visible') {
      if (nextRoundDueAtMs !== null && userId === currentJudgeId && Date.now() >= nextRoundDueAtMs) {
        void resetGame();
      }
      setupGameListeners();
    }
  };
  document.addEventListener('visibilitychange', resumeLiveListeners);
  window.addEventListener('online', resumeLiveListeners);
  window.addEventListener('pageshow', resumeLiveListeners);

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      handTitleEl.textContent = 'Signing in...';
      try {
        await ensureAuthenticatedUser(auth);
      } catch (authErr) {
        const detail = authErr instanceof Error ? authErr.message : String(authErr);
        console.error('Authentication error:', authErr);
        handTitleEl.textContent = 'Sign-in failed';
        showModal(`Authentication failed: ${detail}`);
      }
      return;
    }

    userId = user.uid;
    try {
      handTitleEl.textContent = 'Loading profile...';
      const profileRef = doc(db, userProfilePath(userId));
      let profileSnap = await getDoc(profileRef);
      let profileData = profileSnap.exists() ? (profileSnap.data() as Partial<UserProfile>) : undefined;

      if (!profileData?.userName) {
        const randomName = await generateRandomUserName(db);
        await setDoc(profileRef, { userName: randomName, score: 0 });
        profileSnap = await getDoc(profileRef);
        profileData = profileSnap.data() as Partial<UserProfile>;
      }

      let userName = profileData?.userName ?? 'Player';
      const castGameStateRef = doc(db, gameDocPath(castGameId));
      let gameStateSnap = await getDoc(castGameStateRef);
      const existingPlayers = gameStateSnap.exists()
        ? ((gameStateSnap.data() as Partial<GameState>).players ?? {})
        : {};
      const isAlreadyInGame = Boolean(existingPlayers[userId]);

      const shouldConfirmName =
        !isAlreadyInGame && (isQrEntry || !isNameConfirmedInSession());

      if (shouldConfirmName) {
        handTitleEl.textContent = 'Confirm your name to join...';
        const confirmedName = await promptNameConfirmation(userName);
        if (confirmedName !== userName) {
          userName = confirmedName;
          await setDoc(profileRef, { userName }, { merge: true });
        }
      }
      markNameConfirmedInSession();

      userIdDisplayEl.textContent = userName;
      userIdInputEl.value = userName;
      saveUserIdBtn.disabled = false;

      handTitleEl.textContent = `Joining ${castGameId}...`;

      if (!gameStateSnap.exists()) {
        await seedRoomDeckSettingsIfMissing(db, castGameId);
        const { callCards, responseCards } = await loadActiveDeckCards(db, castGameId);
        const initialCallDraw = buildShuffledDeckValues(callCards);
        const initialResponseDraw = buildShuffledDeckValues(responseCards);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(castGameStateRef);
          if (!snap.exists()) {
            tx.set(castGameStateRef, {
              players: {},
              currentJudgeId: null,
              judgeQueue: [],
              currentCallCard: null,
              cardsInPlay: [],
              winningCard: null,
              CallDraw: initialCallDraw,
              ResponseDraw: initialResponseDraw,
            } satisfies GameState);
          }
        });
        gameStateSnap = await getDoc(castGameStateRef);
      }

      const gameData = gameStateSnap.data() as Partial<GameState>;
      const players = gameData.players ?? {};
      if (!players[userId]) {
        const joinUpdates: Record<string, unknown> = {
          [`players.${userId}`]: { userName, score: 0 },
        };
        if (gameData.currentJudgeId && gameData.currentJudgeId !== userId) {
          joinUpdates.judgeQueue = arrayUnion(userId);
        }
        await updateDoc(castGameStateRef, joinUpdates);
      } else if (players[userId].userName !== userName) {
        await updateDoc(castGameStateRef, {
          [`players.${userId}.userName`]: userName,
        });
      }
      hasJoinedRoom = true;

      if (!gameData.currentJudgeId) {
        await updateDoc(castGameStateRef, { currentJudgeId: userId });
      }

      if (!gameData.currentCallCard) {
        const { callCards } = await loadActiveDeckCards(db, castGameId);
        if (callCards.length > 0) {
          await drawCallCardWithDiscard(db, castGameId, callCards);
        }
      }

      setupGameListeners();
      await refillHandToFive();

      if (castInitialized && window.cast?.framework?.CastContext) {
        const activeSession = window.cast.framework.CastContext.getInstance().getCurrentSession();
        if (activeSession) {
          syncGameWithCastSession(activeSession);
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('Error initializing game session:', err);
      handTitleEl.textContent = 'Could not join game';
      showModal(`Error loading game data: ${detail}`);
    }
  });
}

setupCastBootstrap();
initializeGame();
