import './styles/theme.css';
import QRCode from 'qrcode';
import { signInAnonymously } from 'firebase/auth';
import {
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  CAST_NAMESPACE,
  EARLY_JUDGE_DELAY_SECONDS,
  NEXT_ROUND_DELAY_SECONDS,
  PUBLIC_BASE_URL,
} from './config/firebase-config';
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
  resolveActiveGameId,
  setActiveGameId,
} from './utils/ui';

const RING_CIRCUMFERENCE = 2 * Math.PI * 26;
const initialGameResolution = resolveActiveGameId();

const { auth, db } = initFirebaseServices();
let castReceiverContext: CastReceiverContextInstance | null = null;
let isCastRuntime = false;
let activeGameId = initialGameResolution.gameId;
let hasExplicitActiveGame = initialGameResolution.source !== 'default';
let gameUnsubscribe: Unsubscribe | null = null;
let toastTimeout: number | null = null;
let countdownInterval: number | null = null;
let activeWinnerKey: string | null = null;
let roundCountdownInterval: number | null = null;
let activeRoundKey: string | null = null;
let roundStartedAtMs: number | null = null;
let hasUnlockedEarlyJudgingForRound = false;
let revealedRoundKey: string | null = null;
let revealTimerId: number | null = null;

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
  if (revealTimerId !== null) {
    window.clearTimeout(revealTimerId);
    revealTimerId = null;
  }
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
        updates.currentJudgeId = remainingIds[0];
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

function renderPlayers(
  players: PlayersMap,
  currentJudgeId: string | null,
  submittedPlayerIds: Set<string> = new Set()
): void {
  playerListEl.textContent = '';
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

function setupGameListener(gameId: string, persistSession = true): void {
  activeGameId = gameId;
  if (persistSession) {
    hasExplicitActiveGame = true;
    setActiveGameId(activeGameId);
  }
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
        stopRoundEarlyJudgeTimer();
        clearRevealTimer();
        activeRoundKey = null;
        roundStartedAtMs = null;
        hasUnlockedEarlyJudgingForRound = false;
        revealedRoundKey = null;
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
        revealedRoundKey = null;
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
          } else if (isUnlocked) {
            hasUnlockedEarlyJudgingForRound = true;
          }
        }

        if (submittedAnswers.length > 0) {
          const shouldAnimateShuffleThenReveal =
            allSubmitted && revealedRoundKey !== currentRoundKey;

          if (shouldAnimateShuffleThenReveal) {
            revealedRoundKey = currentRoundKey;
            clearRevealTimer();
          }

          const heading = document.createElement('h2');
          heading.className = 'text-sm font-bold font-display text-teal-300 mb-1.5 shrink-0';
          heading.textContent = shouldAnimateShuffleThenReveal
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

          submittedAnswers.forEach((card, idx) => {
            const cardEl = document.createElement('div');
            if (shouldAnimateShuffleThenReveal) {
              cardEl.className = 'card-playing card-static card-face-down card-shuffling';
              cardEl.style.animationDelay = `${idx * 0.04}s`;
              cardEl.style.setProperty('--shuffle-x', `${idx % 2 === 0 ? 18 : -18}px`);
              cardEl.style.setProperty('--shuffle-rot', `${idx % 2 === 0 ? 6 : -6}deg`);
              cardEl.appendChild(renderFaceDownBack());
            } else if (allSubmitted) {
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

          if (shouldAnimateShuffleThenReveal) {
            const shuffleDurationMs = 620 + Math.min(submittedAnswers.length, 10) * 35;
            revealTimerId = window.setTimeout(() => {
              revealTimerId = null;
              heading.textContent = `Submitted Cards (${submittedAnswers.length}) — Judge's Pick!`;
              Array.from(cardGridEl.children).forEach((child, idx) => {
                const cardEl = child as HTMLElement;
                const card = submittedAnswers[idx];
                if (!card) return;
                cardEl.className = 'card-playing card-static card-flip-reveal';
                cardEl.style.animationDelay = `${idx * 0.06}s`;
                cardEl.textContent = '';
                cardEl.appendChild(createCardInnerElement(card.value));
              });
            }, shuffleDurationMs);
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

async function bootstrapReceiver(): Promise<void> {
  wireRoomCodeControls();
  initializeCastReceiver();
  try {
    await signInAnonymously(auth);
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
