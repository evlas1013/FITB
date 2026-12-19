import './styles/theme.css';
import QRCode from 'qrcode';
import { signInAnonymously } from 'firebase/auth';
import { doc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { CAST_NAMESPACE, NEXT_ROUND_DELAY_SECONDS, PUBLIC_BASE_URL } from './config/firebase-config';
import type { GameState, PlayersMap } from './types/game';
import { gameDocPath, initFirebaseServices } from './utils/firebase-client';
import {
  createCardInnerElement,
  getRequiredElement,
  getWinnerKey,
  launchConfetti,
  normalizeGameId,
  renderPromptWithAnswer,
  renderPromptWithBlanks,
} from './utils/ui';

const RING_CIRCUMFERENCE = 2 * Math.PI * 26;
const initialUrlParams = new URLSearchParams(window.location.search);

const { auth, db } = initFirebaseServices();
let castReceiverContext: CastReceiverContextInstance | null = null;
let isCastRuntime = false;
let activeGameId = normalizeGameId(initialUrlParams.get('gameId'));
let gameUnsubscribe: Unsubscribe | null = null;
let toastTimeout: number | null = null;
let countdownInterval: number | null = null;
let activeWinnerKey: string | null = null;

const callCardTextEl = getRequiredElement<HTMLElement>('call-card-text');
const submittedCardsContainer = getRequiredElement<HTMLElement>('submitted-cards-container');
const playerListEl = getRequiredElement<HTMLElement>('player-list');
const winnerDisplayEl = getRequiredElement<HTMLElement>('winner-display');
const winnerCardEl = getRequiredElement<HTMLElement>('winner-card');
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
const joinQrImgEl = getRequiredElement<HTMLImageElement>('join-qr-img');
const joinQrRoomEl = getRequiredElement<HTMLElement>('join-qr-room');
const tvToastEl = getRequiredElement<HTMLElement>('tv-toast');

async function updateJoinQrCode(gameId: string): Promise<void> {
  const joinUrl = `${PUBLIC_BASE_URL}/sender.html?gameId=${encodeURIComponent(gameId)}`;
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

function renderPlayers(players: PlayersMap, currentJudgeId: string | null): void {
  playerListEl.textContent = '';
  const playerIds = Object.keys(players);

  if (playerIds.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'text-slate-400 text-center italic py-4';
    emptyLi.textContent = 'No players connected yet.';
    playerListEl.appendChild(emptyLi);
    return;
  }

  playerIds.sort((a, b) => {
    const scoreDiff = (players[b]?.score ?? 0) - (players[a]?.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (players[a]?.userName ?? '').localeCompare(players[b]?.userName ?? '');
  });

  playerIds.forEach((playerId) => {
    const player = players[playerId];
    const displayName = player?.userName || 'Player';
    const displayScore = typeof player?.score === 'number' ? player.score : 0;

    const li = document.createElement('li');
    const isJudge = playerId === currentJudgeId;
    li.className = isJudge
      ? 'judge-highlight flex items-center justify-between gap-2'
      : 'player-row flex items-center justify-between gap-2';

    const nameSpan = document.createElement('span');
    nameSpan.className = isJudge ? 'font-bold text-amber-200 truncate' : 'font-semibold text-white truncate';
    nameSpan.textContent = isJudge ? `👑 ${displayName}` : displayName;

    const scoreSpan = document.createElement('span');
    scoreSpan.className = isJudge
      ? 'pill pill-gold font-display text-sm px-2.5 py-0.5'
      : 'pill text-sm px-2.5 py-0.5';
    scoreSpan.textContent = String(displayScore);

    li.appendChild(nameSpan);
    li.appendChild(scoreSpan);
    playerListEl.appendChild(li);
  });
}

function setupGameListener(gameId: string): void {
  activeGameId = gameId;
  roomCodeDisplayEl.textContent = activeGameId;
  void updateJoinQrCode(activeGameId);
  setCastApplicationState(`FITB.FUN - Room ${activeGameId}`);

  gameUnsubscribe?.();
  gameUnsubscribe = null;

  gameUnsubscribe = onSnapshot(
    doc(db, gameDocPath(activeGameId)),
    (docSnap) => {
      if (!docSnap.exists()) {
        stopWinnerCountdown();
        callCardTextEl.textContent = 'Waiting for players to join...';
        submittedCardsContainer.classList.remove('hidden');
        submittedCardsContainer.textContent = '';
        const waiting = document.createElement('div');
        waiting.className = 'text-xl text-slate-300 italic mt-4';
        waiting.textContent = 'Open FITB.FUN on your phone to start the party!';
        submittedCardsContainer.appendChild(waiting);
        winnerDisplayEl.classList.add('hidden');
        winnerDisplayEl.classList.remove('flex');
        renderPlayers({}, null);
        return;
      }

      const data = docSnap.data() as Partial<GameState>;
      const players: PlayersMap = data.players ?? {};
      const currentJudgeId = data.currentJudgeId ?? null;
      const currentCallCard = data.currentCallCard ?? null;
      const submittedAnswers = Array.isArray(data.cardsInPlay) ? data.cardsInPlay : [];
      const winningCard = data.winningCard ?? null;

      renderPlayers(players, currentJudgeId);

      if (winningCard) {
        submittedCardsContainer.classList.add('hidden');
        winnerDisplayEl.classList.remove('hidden');
        winnerDisplayEl.classList.add('flex');

        if (currentCallCard?.value) {
          renderPromptWithAnswer(callCardTextEl, currentCallCard.value, winningCard.value);
        } else {
          callCardTextEl.textContent = winningCard.value;
        }

        winnerCardEl.textContent = '';
        winnerCardEl.appendChild(createCardInnerElement(winningCard.value));

        const winnerUserName = players[winningCard.submittedBy]?.userName || 'Unknown Player';
        winnerNameEl.textContent = `Played by ${winnerUserName}`;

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

        if (submittedAnswers.length > 0) {
          const heading = document.createElement('h2');
          heading.className = 'text-xl font-bold font-display text-teal-300 mb-3';
          heading.textContent = `Submitted Cards (${submittedAnswers.length})`;
          submittedCardsContainer.appendChild(heading);

          const cardGridEl = document.createElement('div');
          cardGridEl.className = 'tv-card-grid';
          submittedAnswers.forEach((card, idx) => {
            const cardEl = document.createElement('div');
            cardEl.className = 'card-playing card-static';
            cardEl.style.animationDelay = `${idx * 0.08}s`;
            cardEl.appendChild(createCardInnerElement(card.value));
            cardGridEl.appendChild(cardEl);
          });
          submittedCardsContainer.appendChild(cardGridEl);
        } else {
          const waitingMsg = document.createElement('div');
          waitingMsg.className = 'text-2xl font-display text-slate-300/80 italic mt-6';
          waitingMsg.textContent = 'Players are cooking up their answers...';
          submittedCardsContainer.appendChild(waitingMsg);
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

async function bootstrapReceiver(): Promise<void> {
  wireRoomCodeControls();
  initializeCastReceiver();
  try {
    await signInAnonymously(auth);
  } catch (authErr) {
    console.warn('Receiver anonymous sign-in failed:', authErr);
  }
  setupGameListener(activeGameId);

  const resumeReceiver = (): void => {
    if (document.visibilityState === 'visible') {
      setupGameListener(activeGameId);
    }
  };
  document.addEventListener('visibilitychange', resumeReceiver);
  window.addEventListener('online', resumeReceiver);
  window.addEventListener('pageshow', resumeReceiver);
}

void bootstrapReceiver();
