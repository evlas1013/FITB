import './styles/theme.css';
import QRCode from 'qrcode';
import {
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  CAST_NAMESPACE,
  EARLY_JUDGE_DELAY_SECONDS,
  HAND_SIZE,
  NEXT_ROUND_DELAY_SECONDS,
  PUBLIC_BASE_URL,
} from './config/firebase-config';
import type { GameDeckSettings, GameState, PlayersMap, SubmittedCard } from './types/game';
import {
  computeNextJudgeState,
  drawCallCardWithDiscard,
  drawResponseCardsWithDiscard,
  ensureAuthenticatedUser,
  gameDeckSettingsPath,
  gameDocPath,
  getDefaultSelectedDeckIds,
  initFirebaseServices,
  loadActiveDeckCards,
  userHandPath,
} from './utils/firebase-client';
import {
  createCardInnerElement,
  getRequiredElement,
  getWinnerKey,
  launchConfetti,
  normalizeGameId,
  renderPromptWithAnswer,
  renderPromptWithBlanks,
  resolveActiveGameId,
  setActiveGameId,
  shuffleSubmittedCardsForRound,
} from './utils/ui';

const RING_CIRCUMFERENCE = 2 * Math.PI * 26;
const initialGameResolution = resolveActiveGameId();

const { auth, db } = initFirebaseServices();
let castReceiverContext: CastReceiverContextInstance | null = null;
let isCastRuntime = false;
let activeGameId = initialGameResolution.gameId;
let hasExplicitActiveGame = initialGameResolution.source !== 'default';
let gameUnsubscribe: Unsubscribe | null = null;
let deckSettingsUnsubscribe: Unsubscribe | null = null;
let lastSeenDeckKey: string | null = null;
let hasActivePlayersInRoom = false;
let toastTimeout: number | null = null;
let countdownInterval: number | null = null;
let activeWinnerKey: string | null = null;
let roundCountdownInterval: number | null = null;
let activeRoundKey: string | null = null;
let roundStartedAtMs: number | null = null;
let hasUnlockedEarlyJudgingForRound = false;
let revealedRoundKey: string | null = null;
let revealedShuffledOrder: SubmittedCard[] | null = null;
let revealTimerIds: number[] = [];

const callCardTextEl = getRequiredElement<HTMLElement>('call-card-text');
const submittedCardsContainer = getRequiredElement<HTMLElement>('submitted-cards-container');
const playerListEl = getRequiredElement<HTMLElement>('player-list');
const winnerDisplayEl = getRequiredElement<HTMLElement>('winner-display');
const winnerNameEl = getRequiredElement<HTMLElement>('winner-name');
const countdownNumberEl = getRequiredElement<HTMLElement>('countdown-number');
const countdownProgressEl = getRequiredElement<SVGCircleElement>('countdown-progress');
const countdownLabelEl = getRequiredElement<HTMLElement>('countdown-label');
const roomCodeDisplayEl = getRequiredElement<HTMLElement>('room-code-display');
const roomCodeBtn = getRequiredElement<HTMLButtonElement>('room-code-btn');
const roomCodeHintEl = getRequiredElement<HTMLElement>('room-code-hint');
const roomCodeForm = getRequiredElement<HTMLFormElement>('room-code-form');
const roomCodeInput = getRequiredElement<HTMLInputElement>('room-code-input');
const roomCodeCancelBtn = getRequiredElement<HTMLButtonElement>('room-code-cancel');
const resetGameControlsEl = getRequiredElement<HTMLElement>('reset-game-controls');
const deckSettingsLinkEl = getRequiredElement<HTMLAnchorElement>('deck-settings-link');
const resetGameBtn = getRequiredElement<HTMLButtonElement>('reset-game-btn');
const resetGameConfirmEl = getRequiredElement<HTMLElement>('reset-game-confirm');
const resetGameConfirmBtn = getRequiredElement<HTMLButtonElement>('reset-game-confirm-btn');
const resetGameCancelBtn = getRequiredElement<HTMLButtonElement>('reset-game-cancel-btn');
const deckBadgesContainerEl = getRequiredElement<HTMLElement>('deck-badges-container');
const deckRefreshBannerEl = getRequiredElement<HTMLElement>('deck-refresh-banner');
const deckRefreshConfirmBtn = getRequiredElement<HTMLButtonElement>('deck-refresh-confirm-btn');
const deckRefreshDismissBtn = getRequiredElement<HTMLButtonElement>('deck-refresh-dismiss-btn');
const joinQrImgEl = getRequiredElement<HTMLImageElement>('join-qr-img');
const joinQrRoomEl = getRequiredElement<HTMLElement>('join-qr-room');
const tvToastEl = getRequiredElement<HTMLElement>('tv-toast');

async function updateJoinQrCode(gameId: string): Promise<void> {
  const joinUrl = `${PUBLIC_BASE_URL}/sender.html?gameId=${encodeURIComponent(gameId)}&entry=qr`;
  joinQrRoomEl.textContent = `Room: ${gameId}`;
  try {
    const dataUrl = await QRCode.toDataURL(joinUrl, {
      width: 240,
      margin: 1,
      color: {
        dark: '#1e1938',
        light: '#ffffff',
      },
    });
    joinQrImgEl.src = dataUrl;
    joinQrImgEl.alt = `Scan to join room ${gameId}`;
  } catch (err) {
    console.warn('Could not generate join QR code:', err);
  }
}

function showTvStatus(message: string, durationMs = 6000): void {
  tvToastEl.textContent = message;
  tvToastEl.classList.remove('hidden');
  if (toastTimeout !== null) {
    window.clearTimeout(toastTimeout);
  }
  if (durationMs > 0) {
    toastTimeout = window.setTimeout(() => {
      tvToastEl.classList.add('hidden');
    }, durationMs);
  }
}

function setCastApplicationState(statusText: string): void {
  if (isCastRuntime && castReceiverContext) {
    try {
      castReceiverContext.setApplicationState(statusText);
    } catch (err) {
      console.warn('Unable to update Cast application state:', err);
    }
  }
}

function broadcastToSenders(payload: Record<string, unknown>): void {
  if (isCastRuntime && castReceiverContext) {
    try {
      castReceiverContext.sendCustomMessage(CAST_NAMESPACE, undefined, payload);
    } catch (err) {
      console.warn('Unable to broadcast custom Cast message:', err);
    }
  }
}

function stopRoundEarlyJudgeTimer(): void {
  if (roundCountdownInterval !== null) {
    window.clearInterval(roundCountdownInterval);
    roundCountdownInterval = null;
  }
}

function clearRevealTimer(): void {
  revealTimerIds.forEach((id) => window.clearTimeout(id));
  revealTimerIds = [];
}

function gatherCardsToCenter(gridEl: HTMLElement, cards: HTMLElement[]): void {
  const gridRect = gridEl.getBoundingClientRect();
  const centerX = gridRect.left + gridRect.width / 2;
  const centerY = gridRect.top + gridRect.height / 2;

  cards.forEach((el, idx) => {
    const rect = el.getBoundingClientRect();
    const cardCenterX = rect.left + rect.width / 2;
    const cardCenterY = rect.top + rect.height / 2;
    const dx = centerX - cardCenterX + (idx - (cards.length - 1) / 2) * 4;
    const dy = centerY - cardCenterY + (idx % 2 === 0 ? -3 : 3);
    const rot = (idx % 2 === 0 ? -1 : 1) * (4 + (idx % 3) * 2);

    el.style.position = 'relative';
    el.style.zIndex = String(10 + idx);
    el.style.transition = 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 380ms ease';
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${rot}deg) scale(1.06)`;
    el.style.boxShadow = '0 14px 28px rgba(0, 0, 0, 0.55)';
  });
}

function riffleCardsAtCenter(gridEl: HTMLElement, cards: HTMLElement[]): void {
  const gridRect = gridEl.getBoundingClientRect();
  const centerX = gridRect.left + gridRect.width / 2;
  const centerY = gridRect.top + gridRect.height / 2;

  cards.forEach((el, idx) => {
    const current = el.getBoundingClientRect();
    // Compute offset from current stacked visual spot by adjusting existing transform delta.
    const splitDir = idx % 2 === 0 ? -1 : 1;
    const currentCenterX = current.left + current.width / 2;
    const currentCenterY = current.top + current.height / 2;
    const targetX = centerX + splitDir * 52;
    const targetY = centerY + (idx % 3 - 1) * 8;
    const stepDx = targetX - currentCenterX;
    const stepDy = targetY - currentCenterY;

    // Read base layout rect without transform by temporarily measuring or parsing? Even simpler:
    // Use Web Animations or accumulate from layout: instead, reset to layout and re-target cleanly!
    const existing = el.style.transform;
    const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(existing);
    const baseDx = match ? Number.parseFloat(match[1] ?? '0') : 0;
    const baseDy = match ? Number.parseFloat(match[2] ?? '0') : 0;
    const rot = splitDir * 10;

    el.style.zIndex = String(10 + ((idx + Math.floor(cards.length / 2)) % cards.length));
    el.style.transition = 'transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1)';
    el.style.transform = `translate3d(${baseDx + stepDx}px, ${baseDy + stepDy}px, 0) rotate(${rot}deg) scale(1.08)`;
  });
}

function dealCardsToFinalOrder(gridEl: HTMLElement, finalOrder: HTMLElement[]): void {
  const beforeRects = new Map<HTMLElement, DOMRect>();
  finalOrder.forEach((el) => {
    beforeRects.set(el, el.getBoundingClientRect());
  });

  finalOrder.forEach((el) => {
    el.style.transition = 'none';
    el.style.transform = '';
    gridEl.appendChild(el);
  });

  finalOrder.forEach((el, idx) => {
    const before = beforeRects.get(el);
    if (!before) return;
    const after = el.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    const rot = idx % 2 === 0 ? -5 : 5;
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${rot}deg) scale(1.06)`;
  });

  void gridEl.offsetWidth;

  finalOrder.forEach((el, idx) => {
    el.style.transition = `transform 460ms cubic-bezier(0.22, 1, 0.36, 1) ${idx * 35}ms, box-shadow 460ms ease`;
    el.style.transform = 'translate3d(0, 0, 0) rotate(0deg) scale(1)';
    el.style.boxShadow = '';
    el.style.zIndex = '';
  });
}

function getEarlyJudgeRemainingSeconds(): number {
  if (roundStartedAtMs === null) return EARLY_JUDGE_DELAY_SECONDS;
  const elapsedSeconds = (Date.now() - roundStartedAtMs) / 1000;
  return Math.max(0, Math.ceil(EARLY_JUDGE_DELAY_SECONDS - elapsedSeconds));
}

async function unlockEarlyJudgingInFirestore(expectedRoundKey: string): Promise<void> {
  if (hasUnlockedEarlyJudgingForRound || activeRoundKey !== expectedRoundKey) {
    return;
  }
  hasUnlockedEarlyJudgingForRound = true;
  try {
    await updateDoc(doc(db, gameDocPath(activeGameId)), {
      earlyJudgingUnlocked: true,
    });
  } catch (error) {
    hasUnlockedEarlyJudgingForRound = false;
    console.warn('Could not unlock early judging in Firestore:', error);
  }
}

function stopWinnerCountdown(): void {
  if (countdownInterval !== null) {
    window.clearInterval(countdownInterval);
    countdownInterval = null;
  }
  activeWinnerKey = null;
  countdownNumberEl.textContent = String(NEXT_ROUND_DELAY_SECONDS);
  countdownLabelEl.textContent = 'Next round starting soon...';
  countdownProgressEl.style.transition = 'none';
  countdownProgressEl.style.strokeDashoffset = '0';
}

function startWinnerCountdown(winnerKey: string): void {
  if (activeWinnerKey === winnerKey) {
    return;
  }
  stopWinnerCountdown();
  activeWinnerKey = winnerKey;
  launchConfetti(42);

  let secondsLeft = NEXT_ROUND_DELAY_SECONDS;
  const updateVisuals = (): void => {
    if (secondsLeft > 0) {
      countdownNumberEl.textContent = String(secondsLeft);
      countdownLabelEl.textContent =
        secondsLeft === 1
          ? 'Next round in 1 second...'
          : `Next round in ${secondsLeft} seconds...`;
    } else {
      countdownNumberEl.textContent = '!';
      countdownLabelEl.textContent = 'Dealing next round...';
    }
    countdownNumberEl.classList.remove('countdown-pop');
    void countdownNumberEl.offsetWidth;
    countdownNumberEl.classList.add('countdown-pop');
  };

  countdownProgressEl.style.transition = 'none';
  countdownProgressEl.style.strokeDashoffset = '0';
  void countdownProgressEl.getBoundingClientRect();
  countdownProgressEl.style.transition = `stroke-dashoffset ${NEXT_ROUND_DELAY_SECONDS}s linear`;
  countdownProgressEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  updateVisuals();

  countdownInterval = window.setInterval(() => {
    secondsLeft = Math.max(0, secondsLeft - 1);
    updateVisuals();
    if (secondsLeft <= 0 && countdownInterval !== null) {
      window.clearInterval(countdownInterval);
      countdownInterval = null;
    }
  }, 1000);
}

function initializeCastReceiver(): void {
  const framework = window.cast?.framework;
  if (!framework?.CastReceiverContext || !framework.CastReceiverOptions || !framework.system) {
    return;
  }

  try {
    castReceiverContext = framework.CastReceiverContext.getInstance();

    castReceiverContext.addEventListener(framework.system.EventType.READY, () => {
      isCastRuntime = true;
      roomCodeHintEl.classList.add('hidden');
      resetGameControlsEl.classList.add('hidden');
      deckSettingsLinkEl.classList.add('hidden');
      deckRefreshBannerEl.classList.add('hidden');
      setCastApplicationState(`FITB.FUN - Room ${activeGameId}`);
      // Announce current room so connected senders immediately re-sync if mismatched.
      broadcastToSenders({
        type: 'RECEIVER_STATE',
        gameId: activeGameId,
      });
    });

    castReceiverContext.addEventListener(framework.system.EventType.SENDER_CONNECTED, (event) => {
      if (!event.senderId || !castReceiverContext) return;
      try {
        castReceiverContext.sendCustomMessage(CAST_NAMESPACE, event.senderId, {
          type: 'RECEIVER_STATE',
          gameId: activeGameId,
        });
      } catch (err) {
        console.warn('Failed sending initial state to sender:', err);
      }
    });

    castReceiverContext.addCustomMessageListener(CAST_NAMESPACE, (event) => {
      let payload = event.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }

      if (
        payload &&
        typeof payload === 'object' &&
        'type' in payload &&
        (payload as { type: unknown }).type === 'SYNC_GAME' &&
        'gameId' in payload &&
        typeof (payload as { gameId: unknown }).gameId === 'string'
      ) {
        const requestedGameId = normalizeGameId((payload as { gameId: string }).gameId);
        if (requestedGameId !== activeGameId) {
          setupGameListener(requestedGameId);
        }
        if (event.senderId && castReceiverContext) {
          try {
            castReceiverContext.sendCustomMessage(CAST_NAMESPACE, event.senderId, {
              type: 'GAME_SYNCED',
              gameId: activeGameId,
            });
          } catch (err) {
            console.warn('Failed acknowledging SYNC_GAME:', err);
          }
        }
      }
    });

    const options = new framework.CastReceiverOptions();
    options.disableIdleTimeout = true;
    options.statusText = `FITB.FUN - Room ${activeGameId}`;
    options.customNamespaces = {
      [CAST_NAMESPACE]: framework.system.MessageType.JSON,
    };

    castReceiverContext.start(options);
  } catch (err) {
    console.warn('CastReceiverContext start warning (expected outside Cast hardware):', err);
  }
}

async function kickPlayer(playerId: string, displayName: string): Promise<void> {
  try {
    const gameRef = doc(db, gameDocPath(activeGameId));
    const snap = await getDoc(gameRef);
    if (!snap.exists()) return;

    const data = snap.data() as Partial<GameState>;
    const players = data.players ?? {};
    if (!players[playerId]) return;

    const remainingIds = Object.keys(players).filter((id) => id !== playerId);
    if (remainingIds.length === 0) {
      await deleteDoc(gameRef);
    } else {
      const updates: Record<string, unknown> = {
        [`players.${playerId}`]: deleteField(),
      };
      const cardsInPlay = Array.isArray(data.cardsInPlay) ? data.cardsInPlay : [];
      const filteredCards = cardsInPlay.filter((card) => card.submittedBy !== playerId);
      if (filteredCards.length !== cardsInPlay.length) {
        updates.cardsInPlay = filteredCards;
      }
      if (data.currentJudgeId === playerId) {
        const { nextJudgeId, nextJudgeQueue } = computeNextJudgeState(
          players,
          data.judgeQueue,
          playerId,
          [playerId]
        );
        updates.currentJudgeId = nextJudgeId;
        updates.judgeQueue = nextJudgeQueue;
      } else if (Array.isArray(data.judgeQueue)) {
        updates.judgeQueue = data.judgeQueue.filter((id) => id !== playerId);
      }
      if (data.winningCard?.submittedBy === playerId) {
        updates.winningCard = null;
      }
      await updateDoc(gameRef, updates);
    }

    showTvStatus(`Removed ${displayName} from room`, 3000);
  } catch (error) {
    console.error('Error kicking player:', error);
    showTvStatus(`Could not remove ${displayName}`, 4000);
  }
}

function createTrophyIcon(rank: 1 | 2 | 3): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add(
    'tv-trophy-icon',
    rank === 1 ? 'tv-trophy-gold' : rank === 2 ? 'tv-trophy-silver' : 'tv-trophy-bronze'
  );
  const title = document.createElementNS(svgNS, 'title');
  title.textContent = rank === 1 ? '1st place' : rank === 2 ? '2nd place' : '3rd place';
  svg.appendChild(title);

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute(
    'd',
    'M19 4h-2V3a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1H5a1 1 0 0 0-1 1v2a4 4 0 0 0 3.24 3.93A5.01 5.01 0 0 0 11 14.9V18H8a1 1 0 0 0 0 2h8a1 1 0 0 0 0-2h-3v-3.1a5.01 5.01 0 0 0 3.76-3.97A4 4 0 0 0 20 7V5a1 1 0 0 0-1-1ZM6 7V6h1v2.82A2 2 0 0 1 6 7Zm12 0a2 2 0 0 1-1 1.82V6h1v1Z'
  );
  path.setAttribute('fill', 'currentColor');
  svg.appendChild(path);
  return svg;
}

function renderPlayers(
  players: PlayersMap,
  currentJudgeId: string | null,
  submittedPlayerIds: Set<string> = new Set()
): void {
  playerListEl.textContent = '';
  // Keep static order matching computeNextJudgeState (Object.keys(players))
  const playerIds = Object.keys(players);

  const count = playerIds.length;
  const densityClass =
    count <= 6
      ? 'player-density-1'
      : count <= 10
        ? 'player-density-2'
        : count <= 18
          ? 'player-density-3'
          : 'player-density-4';
  playerListEl.className = `tv-player-list ${densityClass} overflow-y-auto flex-1 min-h-0 pr-0.5`;

  if (count === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'text-slate-400 text-xs text-center italic py-4 col-span-full';
    emptyLi.textContent = 'No players connected yet.';
    playerListEl.appendChild(emptyLi);
    return;
  }

  const positiveDistinctScores = Array.from(
    new Set(
      playerIds
        .map((id) => (typeof players[id]?.score === 'number' ? players[id].score : 0))
        .filter((score) => score > 0)
    )
  ).sort((a, b) => b - a);
  const rankByScore = new Map<number, 1 | 2 | 3>();
  positiveDistinctScores.slice(0, 3).forEach((score, index) => {
    rankByScore.set(score, (index + 1) as 1 | 2 | 3);
  });

  playerIds.forEach((playerId) => {
    const player = players[playerId];
    const displayName = player?.userName || 'Player';
    const displayScore = typeof player?.score === 'number' ? player.score : 0;
    const rank = rankByScore.get(displayScore);

    const li = document.createElement('li');
    const isJudge = playerId === currentJudgeId;
    const hasSubmitted = !isJudge && submittedPlayerIds.has(playerId);
    li.className = isJudge
      ? 'judge-highlight flex items-center justify-between gap-2'
      : hasSubmitted
        ? 'player-row player-submitted flex items-center justify-between gap-2'
        : 'player-row flex items-center justify-between gap-2';

    const nameSpan = document.createElement('span');
    nameSpan.className = isJudge
      ? 'tv-player-name font-bold text-amber-200'
      : 'tv-player-name font-semibold text-white';
    nameSpan.textContent = isJudge ? `👑 ${displayName}` : displayName;

    const rightWrap = document.createElement('div');
    rightWrap.className = 'flex items-center gap-1.5 shrink-0';

    if (rank) {
      rightWrap.appendChild(createTrophyIcon(rank));
    }

    const scoreSpan = document.createElement('span');
    scoreSpan.className = isJudge
      ? 'pill pill-gold font-display text-xs px-2 py-0.5'
      : 'pill text-xs px-2 py-0.5';
    scoreSpan.textContent = String(displayScore);
    rightWrap.appendChild(scoreSpan);

    if (!isCastRuntime) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className =
        'w-5 h-5 rounded-full flex items-center justify-center text-[11px] text-slate-400 hover:text-white hover:bg-rose-500/80 transition cursor-pointer';
      kickBtn.title = `Remove ${displayName}`;
      kickBtn.setAttribute('aria-label', `Remove ${displayName}`);
      kickBtn.textContent = '✕';
      kickBtn.addEventListener('click', () => {
        kickBtn.disabled = true;
        void kickPlayer(playerId, displayName);
      });
      rightWrap.appendChild(kickBtn);
    }

    li.appendChild(nameSpan);
    li.appendChild(rightWrap);
    playerListEl.appendChild(li);
  });
}

function renderSelectedDeckBadges(packNames: string[]): void {
  deckBadgesContainerEl.textContent = '';

  packNames.forEach((deckName) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'tv-deck-card';
    cardEl.title = `Active pack: ${deckName}`;

    const nameEl = document.createElement('span');
    nameEl.className = 'truncate';
    nameEl.textContent = deckName;

    cardEl.appendChild(nameEl);
    deckBadgesContainerEl.appendChild(cardEl);
  });
}

function setupDeckSettingsListener(gameId: string): void {
  deckSettingsUnsubscribe?.();
  deckSettingsUnsubscribe = null;
  lastSeenDeckKey = null;
  deckRefreshBannerEl.classList.add('hidden');

  deckSettingsUnsubscribe = onSnapshot(
    doc(db, gameDeckSettingsPath(gameId)),
    (settingsSnap) => {
      const data = settingsSnap.exists()
        ? (settingsSnap.data() as Partial<GameDeckSettings>)
        : undefined;
      const callDecks = Array.isArray(data?.callDecks) ? data.callDecks : [];
      const responseDecks = Array.isArray(data?.responseDecks) ? data.responseDecks : [];
      const combinedPacks = Array.from(new Set([...callDecks, ...responseDecks]));
      const activePacks =
        combinedPacks.length > 0 ? combinedPacks : getDefaultSelectedDeckIds();

      renderSelectedDeckBadges(activePacks);

      const nextKey = JSON.stringify(activePacks);
      if (lastSeenDeckKey !== null && nextKey !== lastSeenDeckKey) {
        if (!isCastRuntime && hasActivePlayersInRoom) {
          deckRefreshBannerEl.classList.remove('hidden');
        }
      }
      lastSeenDeckKey = nextKey;
    },
    (err) => {
      console.warn('Deck settings listener error on receiver:', err);
      renderSelectedDeckBadges(getDefaultSelectedDeckIds());
    }
  );
}

async function refreshAllHandsAndCall(): Promise<void> {
  if (isCastRuntime) return;
  deckRefreshConfirmBtn.disabled = true;
  deckRefreshDismissBtn.disabled = true;
  try {
    const gameRef = doc(db, gameDocPath(activeGameId));
    const gameSnap = await getDoc(gameRef);
    if (!gameSnap.exists()) {
      deckRefreshBannerEl.classList.add('hidden');
      showTvStatus('No active game in this room.', 3000);
      return;
    }

    const gameData = gameSnap.data() as Partial<GameState>;
    const playerIds = Object.keys(gameData.players ?? {});
    const { callCards, responseCards } = await loadActiveDeckCards(db, activeGameId);

    if (callCards.length === 0 || responseCards.length === 0) {
      showTvStatus('Selected decks must have both call and response cards.', 4500);
      return;
    }

    await updateDoc(gameRef, {
      CallDraw: [],
      ResponseDraw: [],
    });

    for (const playerId of playerIds) {
      const freshHand = await drawResponseCardsWithDiscard(
        db,
        activeGameId,
        responseCards,
        HAND_SIZE,
        []
      );
      await setDoc(doc(db, userHandPath(playerId)), { hand: freshHand });
    }

    await drawCallCardWithDiscard(db, activeGameId, callCards, {
      cardsInPlay: [],
      winningCard: null,
      earlyJudgingUnlocked: false,
    });

    deckRefreshBannerEl.classList.add('hidden');
    showTvStatus('Refreshed all player hands & call card!', 3500);
  } catch (error) {
    console.error('Error refreshing hands and call card:', error);
    showTvStatus('Could not refresh hands and call card.', 4500);
  } finally {
    deckRefreshConfirmBtn.disabled = false;
    deckRefreshDismissBtn.disabled = false;
  }
}

function setupGameListener(gameId: string, persistSession = true): void {
  activeGameId = gameId;
  if (persistSession) {
    hasExplicitActiveGame = true;
    setActiveGameId(activeGameId);
  }
  roomCodeDisplayEl.textContent = activeGameId;
  deckSettingsLinkEl.href = `settings.html?gameId=${encodeURIComponent(activeGameId)}&returnTo=receiver`;
  void updateJoinQrCode(activeGameId);
  setCastApplicationState(`FITB.FUN - Room ${activeGameId}`);
  setupDeckSettingsListener(activeGameId);

  gameUnsubscribe?.();
  gameUnsubscribe = null;

  gameUnsubscribe = onSnapshot(
    doc(db, gameDocPath(activeGameId)),
    (docSnap) => {
      if (!docSnap.exists()) {
        hasActivePlayersInRoom = false;
        deckRefreshBannerEl.classList.add('hidden');
        resetGameBtn.disabled = true;
        setResetConfirmOpen(false);
        stopWinnerCountdown();
        stopRoundEarlyJudgeTimer();
        clearRevealTimer();
        activeRoundKey = null;
        roundStartedAtMs = null;
        hasUnlockedEarlyJudgingForRound = false;
        revealedRoundKey = null;
        revealedShuffledOrder = null;
        callCardTextEl.textContent = 'Waiting for players to join...';
        submittedCardsContainer.classList.remove('hidden');
        submittedCardsContainer.textContent = '';
        const waiting = document.createElement('div');
        waiting.className = 'text-xl text-slate-300 italic mt-4';
        waiting.textContent =
          'Open FITB.FUN on your phone or scan the QR code to start the party!';
        submittedCardsContainer.appendChild(waiting);
        winnerDisplayEl.classList.add('hidden');
        winnerDisplayEl.classList.remove('flex');
        renderPlayers({}, null);
        return;
      }

      resetGameBtn.disabled = false;
      const data = docSnap.data() as Partial<GameState>;
      const players: PlayersMap = data.players ?? {};
      hasActivePlayersInRoom = Object.keys(players).length > 0;
      const currentJudgeId = data.currentJudgeId ?? null;
      const currentCallCard = data.currentCallCard ?? null;
      const submittedAnswers = Array.isArray(data.cardsInPlay) ? data.cardsInPlay : [];
      const winningCard = data.winningCard ?? null;
      const submittedPlayerIds = winningCard
        ? new Set<string>()
        : new Set(submittedAnswers.map((card) => card.submittedBy).filter(Boolean));

      renderPlayers(players, currentJudgeId, submittedPlayerIds);

      if (winningCard) {
        stopRoundEarlyJudgeTimer();
        clearRevealTimer();
        activeRoundKey = null;
        roundStartedAtMs = null;
        hasUnlockedEarlyJudgingForRound = false;
        const currentRoundKey = `${currentJudgeId ?? ''}|${currentCallCard?.value ?? ''}`;
        const displayCards =
          revealedRoundKey === currentRoundKey && revealedShuffledOrder
            ? revealedShuffledOrder
            : submittedAnswers;

        submittedCardsContainer.classList.remove('hidden');
        winnerDisplayEl.classList.remove('hidden');
        winnerDisplayEl.classList.add('flex');

        if (currentCallCard?.value) {
          renderPromptWithAnswer(callCardTextEl, currentCallCard.value, winningCard.value);
        } else {
          callCardTextEl.textContent = winningCard.value;
        }

        const winnerUserName = players[winningCard.submittedBy]?.userName || 'Unknown Player';
        winnerNameEl.textContent = `Played by ${winnerUserName}`;

        submittedCardsContainer.textContent = '';
        const heading = document.createElement('h2');
        heading.className = 'tv-winner-banner shrink-0';
        const trophySpan = document.createElement('span');
        trophySpan.className = 'tv-winner-trophy';
        trophySpan.textContent = '🏆';
        const winnerTextSpan = document.createElement('span');
        winnerTextSpan.className = 'tv-winner-banner-text';
        winnerTextSpan.textContent = `${winnerUserName} is the winner!`;
        heading.appendChild(trophySpan);
        heading.appendChild(document.createTextNode(' '));
        heading.appendChild(winnerTextSpan);
        submittedCardsContainer.appendChild(heading);

        const cardsToRender = displayCards.length > 0 ? displayCards : [winningCard];
        const count = cardsToRender.length;
        const densityClass =
          count <= 4
            ? 'tv-density-1'
            : count <= 8
              ? 'tv-density-2'
              : count <= 14
                ? 'tv-density-3'
                : 'tv-density-4';

        const cardGridEl = document.createElement('div');
        cardGridEl.className = `tv-card-grid ${densityClass} py-3`;

        cardsToRender.forEach((card) => {
          const isWinner =
            card.submittedBy === winningCard.submittedBy && card.value === winningCard.value;
          const authorName = players[card.submittedBy]?.userName || 'Unknown Player';

          const slotEl = document.createElement('div');
          slotEl.className = 'tv-reveal-slot';

          const cardEl = document.createElement('div');
          cardEl.className = isWinner
            ? 'card-playing card-static tv-winner-card-shiny'
            : 'card-playing card-static tv-loser-card';
          cardEl.appendChild(createCardInnerElement(card.value));

          slotEl.appendChild(cardEl);
          if (!isWinner) {
            const authorBadge = document.createElement('span');
            authorBadge.className = 'pill text-xs px-2 py-0.5 text-slate-200 tv-card-author';
            authorBadge.textContent = authorName;
            slotEl.appendChild(authorBadge);
          }
          cardGridEl.appendChild(slotEl);
        });
        submittedCardsContainer.appendChild(cardGridEl);

        startWinnerCountdown(getWinnerKey(winningCard.submittedBy, winningCard.value, currentJudgeId));
        setCastApplicationState(`FITB.FUN - Winner: ${winnerUserName}`);
        broadcastToSenders({
          type: 'ROUND_WINNER',
          gameId: activeGameId,
          winnerName: winnerUserName,
        });
      } else {
        stopWinnerCountdown();
        winnerDisplayEl.classList.add('hidden');
        winnerDisplayEl.classList.remove('flex');
        submittedCardsContainer.classList.remove('hidden');

        if (currentCallCard?.value) {
          renderPromptWithBlanks(callCardTextEl, currentCallCard.value);
        } else {
          callCardTextEl.textContent = 'Waiting for a prompt...';
        }

        submittedCardsContainer.textContent = '';

        const nonJudgeIds = Object.keys(players).filter((id) => id !== currentJudgeId);
        const submittedByIds = new Set(submittedAnswers.map((card) => card.submittedBy));
        const allSubmitted =
          nonJudgeIds.length > 0 && nonJudgeIds.every((id) => submittedByIds.has(id));
        const isUnlocked = Boolean(data.earlyJudgingUnlocked);

        const currentRoundKey = `${currentJudgeId ?? ''}|${currentCallCard?.value ?? ''}`;
        if (nonJudgeIds.length === 0 || allSubmitted) {
          stopRoundEarlyJudgeTimer();
          activeRoundKey = null;
          roundStartedAtMs = null;
          hasUnlockedEarlyJudgingForRound = false;
        } else {
          if (currentRoundKey !== activeRoundKey) {
            stopRoundEarlyJudgeTimer();
            clearRevealTimer();
            activeRoundKey = currentRoundKey;
            roundStartedAtMs = Date.now();
            hasUnlockedEarlyJudgingForRound = isUnlocked;
            revealedRoundKey = null;
            revealedShuffledOrder = null;
          } else if (isUnlocked) {
            hasUnlockedEarlyJudgingForRound = true;
          }
        }

        if (submittedAnswers.length > 0) {
          const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          const shouldAnimateShuffleThenReveal =
            allSubmitted && revealedRoundKey !== currentRoundKey;

          if (shouldAnimateShuffleThenReveal) {
            revealedRoundKey = currentRoundKey;
            revealedShuffledOrder = shuffleSubmittedCardsForRound(
              submittedAnswers,
              currentRoundKey
            );
            clearRevealTimer();
          }

          const displayCards =
            allSubmitted && revealedRoundKey === currentRoundKey && revealedShuffledOrder
              ? revealedShuffledOrder
              : submittedAnswers;

          const heading = document.createElement('h2');
          heading.className = 'text-sm font-bold font-display text-teal-300 mb-1.5 shrink-0';
          heading.textContent =
            shouldAnimateShuffleThenReveal && !prefersReducedMotion
              ? 'Shuffling Cards...'
              : allSubmitted
                ? `Submitted Cards (${submittedAnswers.length}) — Judge's Pick!`
                : `Submitted Cards (${submittedAnswers.length}/${nonJudgeIds.length || submittedAnswers.length}) — Face Down`;
          submittedCardsContainer.appendChild(heading);

          const count = submittedAnswers.length;
          const densityClass =
            count <= 4
              ? 'tv-density-1'
              : count <= 8
                ? 'tv-density-2'
                : count <= 14
                  ? 'tv-density-3'
                  : 'tv-density-4';

          const cardGridEl = document.createElement('div');
          cardGridEl.className = `tv-card-grid ${densityClass}`;

          const renderFaceDownBack = (): HTMLDivElement => {
            const back = document.createElement('div');
            back.className = 'card-back-emblem';
            const mark = document.createElement('span');
            mark.className = 'text-lg leading-none';
            mark.textContent = '?';
            const brand = document.createElement('span');
            brand.className = 'text-[9px] uppercase opacity-75';
            brand.textContent = 'FITB.FUN';
            back.appendChild(mark);
            back.appendChild(brand);
            return back;
          };

          if (shouldAnimateShuffleThenReveal && !prefersReducedMotion) {
            const cardElMap = new Map<SubmittedCard, HTMLElement>();
            const initialEls: HTMLElement[] = [];

            submittedAnswers.forEach((card) => {
              const cardEl = document.createElement('div');
              cardEl.className = 'card-playing card-static card-face-down';
              cardEl.appendChild(renderFaceDownBack());
              cardGridEl.appendChild(cardEl);
              cardElMap.set(card, cardEl);
              initialEls.push(cardEl);
            });
            submittedCardsContainer.appendChild(cardGridEl);

            const finalCards = revealedShuffledOrder ?? submittedAnswers;
            const finalOrderEls = finalCards
              .map((card) => cardElMap.get(card))
              .filter((el): el is HTMLElement => Boolean(el));

            const gatherTimer = window.setTimeout(() => {
              window.requestAnimationFrame(() => {
                gatherCardsToCenter(cardGridEl, initialEls);
              });
            }, 50);

            const riffleTimer = window.setTimeout(() => {
              window.requestAnimationFrame(() => {
                riffleCardsAtCenter(cardGridEl, initialEls);
              });
            }, 470);

            const dealTimer = window.setTimeout(() => {
              window.requestAnimationFrame(() => {
                dealCardsToFinalOrder(cardGridEl, finalOrderEls);
              });
            }, 840);

            const revealDelayMs = 1360 + Math.min(finalCards.length, 10) * 35;
            const revealTimer = window.setTimeout(() => {
              clearRevealTimer();
              heading.textContent = `Submitted Cards (${submittedAnswers.length}) — Judge's Pick!`;
              finalCards.forEach((card, idx) => {
                const cardEl = cardElMap.get(card);
                if (!cardEl) return;
                cardEl.style.transition = '';
                cardEl.style.transform = '';
                cardEl.style.position = '';
                cardEl.className = 'card-playing card-static card-flip-reveal';
                cardEl.style.animationDelay = `${idx * 0.06}s`;
                cardEl.textContent = '';
                cardEl.appendChild(createCardInnerElement(card.value));
              });
            }, revealDelayMs);

            revealTimerIds = [gatherTimer, riffleTimer, dealTimer, revealTimer];
          } else {
            displayCards.forEach((card, idx) => {
              const cardEl = document.createElement('div');
              if (allSubmitted) {
                cardEl.className = 'card-playing card-static';
                cardEl.style.animationDelay = `${idx * 0.06}s`;
                cardEl.appendChild(createCardInnerElement(card.value));
              } else {
                cardEl.className = 'card-playing card-static card-face-down';
                cardEl.style.animationDelay = `${idx * 0.06}s`;
                cardEl.appendChild(renderFaceDownBack());
              }
              cardGridEl.appendChild(cardEl);
            });
            submittedCardsContainer.appendChild(cardGridEl);
          }
        } else {
          const waitingMsg = document.createElement('div');
          waitingMsg.className = 'text-lg font-display text-slate-300/80 italic mt-3';
          waitingMsg.textContent = 'Players are cooking up their answers...';
          submittedCardsContainer.appendChild(waitingMsg);
        }

        if (nonJudgeIds.length > 0 && !allSubmitted && activeRoundKey) {
          const roundKeyForTimer = activeRoundKey;
          const statusEl = document.createElement('div');
          statusEl.id = 'early-judge-status';
          statusEl.className = 'pill text-xs mt-2.5 shrink-0';

          const syncReceiverCountdown = (): void => {
            const remaining = getEarlyJudgeRemainingSeconds();
            if (isUnlocked || hasUnlockedEarlyJudgingForRound || remaining <= 0) {
              statusEl.className = 'pill pill-gold text-xs mt-2.5 shrink-0';
              statusEl.textContent =
                submittedAnswers.length > 0
                  ? 'Time up — Judge can start judging now!'
                  : 'Time up — Waiting for at least 1 card';
              if (!isUnlocked && !hasUnlockedEarlyJudgingForRound) {
                void unlockEarlyJudgingInFirestore(roundKeyForTimer);
              }
              stopRoundEarlyJudgeTimer();
            } else {
              statusEl.className = 'pill text-xs mt-2.5 shrink-0';
              statusEl.textContent = `Judge can skip wait in ${remaining}s`;
            }
          };

          syncReceiverCountdown();
          submittedCardsContainer.appendChild(statusEl);

          if (!isUnlocked && !hasUnlockedEarlyJudgingForRound && roundCountdownInterval === null) {
            roundCountdownInterval = window.setInterval(() => {
              const liveStatusEl = document.getElementById('early-judge-status');
              if (!liveStatusEl || activeRoundKey !== roundKeyForTimer) {
                stopRoundEarlyJudgeTimer();
                return;
              }
              const remaining = getEarlyJudgeRemainingSeconds();
              if (remaining <= 0) {
                liveStatusEl.className = 'pill pill-gold text-xs mt-2.5 shrink-0';
                liveStatusEl.textContent =
                  submittedAnswers.length > 0
                    ? 'Time up — Judge can start judging now!'
                    : 'Time up — Waiting for at least 1 card';
                void unlockEarlyJudgingInFirestore(roundKeyForTimer);
                stopRoundEarlyJudgeTimer();
              } else {
                liveStatusEl.textContent = `Judge can skip wait in ${remaining}s`;
              }
            }, 1000);
          }
        }

        setCastApplicationState(
          `FITB.FUN - Room ${activeGameId} (${Object.keys(players).length} players)`
        );
      }
    },
    (err) => {
      console.error('Firestore game listener error on receiver:', err);
      showTvStatus('Unable to read game state (check connection/permissions).', 10000);
    }
  );
}

function setRoomEditorOpen(open: boolean): void {
  if (open) {
    roomCodeInput.value = activeGameId;
    roomCodeBtn.classList.add('hidden');
    roomCodeForm.classList.remove('hidden');
    roomCodeInput.focus();
    roomCodeInput.select();
  } else {
    roomCodeForm.classList.add('hidden');
    roomCodeBtn.classList.remove('hidden');
  }
}

function wireRoomCodeControls(): void {
  roomCodeBtn.addEventListener('click', () => {
    if (isCastRuntime) return;
    setRoomEditorOpen(true);
  });

  roomCodeCancelBtn.addEventListener('click', () => {
    setRoomEditorOpen(false);
  });

  roomCodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      setRoomEditorOpen(false);
    }
  });

  roomCodeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const nextGameId = normalizeGameId(roomCodeInput.value);
    setRoomEditorOpen(false);
    if (nextGameId !== activeGameId) {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('gameId', nextGameId);
      window.history.replaceState({}, '', nextUrl.toString());
      setupGameListener(nextGameId);
      showTvStatus(`Switched to room: ${nextGameId}`, 3000);
    }
  });
}

function setResetConfirmOpen(open: boolean): void {
  if (open) {
    resetGameBtn.classList.add('hidden');
    resetGameConfirmEl.classList.remove('hidden');
  } else {
    resetGameConfirmEl.classList.add('hidden');
    resetGameBtn.classList.remove('hidden');
  }
}

async function resetGame(): Promise<void> {
  if (isCastRuntime) return;
  resetGameConfirmBtn.disabled = true;
  resetGameCancelBtn.disabled = true;
  try {
    await deleteDoc(doc(db, gameDocPath(activeGameId)));
    setResetConfirmOpen(false);
    showTvStatus('Game reset — all players removed', 3500);
  } catch (error) {
    console.error('Error resetting game:', error);
    showTvStatus('Could not reset game', 4000);
  } finally {
    resetGameConfirmBtn.disabled = false;
    resetGameCancelBtn.disabled = false;
  }
}

function wireResetGameControls(): void {
  resetGameBtn.addEventListener('click', () => {
    if (isCastRuntime || resetGameBtn.disabled) return;
    setResetConfirmOpen(true);
  });

  resetGameCancelBtn.addEventListener('click', () => {
    setResetConfirmOpen(false);
  });

  resetGameConfirmBtn.addEventListener('click', () => {
    void resetGame();
  });
}

function wireDeckRefreshControls(): void {
  deckRefreshConfirmBtn.addEventListener('click', () => {
    void refreshAllHandsAndCall();
  });

  deckRefreshDismissBtn.addEventListener('click', () => {
    deckRefreshBannerEl.classList.add('hidden');
  });
}

async function bootstrapReceiver(): Promise<void> {
  wireRoomCodeControls();
  wireResetGameControls();
  wireDeckRefreshControls();
  initializeCastReceiver();
  try {
    await ensureAuthenticatedUser(auth);
  } catch (authErr) {
    console.warn('Receiver anonymous sign-in failed:', authErr);
  }
  setupGameListener(activeGameId, hasExplicitActiveGame);

  const resumeReceiver = (): void => {
    if (document.visibilityState === 'visible') {
      setupGameListener(activeGameId, hasExplicitActiveGame);
    }
  };
  document.addEventListener('visibilitychange', resumeReceiver);
  window.addEventListener('online', resumeReceiver);
  window.addEventListener('pageshow', resumeReceiver);
}

void bootstrapReceiver();
