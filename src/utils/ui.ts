export function getRequiredElement<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required element #${id} not found in document.`);
  }
  return el as unknown as T;
}

export function normalizeGameId(raw: string | null): string {
  const trimmed = (raw ?? 'game1').trim();
  if (!trimmed) return 'game1';
  return trimmed.slice(0, 100);
}

export function getCardFontSize(text = ''): string {
  const length = text.length;
  if (length > 120) return '0.82rem';
  if (length > 85) return '0.92rem';
  if (length > 55) return '1.05rem';
  if (length > 32) return '1.15rem';
  return '1.28rem';
}

export function createCardInnerElement(text = ''): HTMLDivElement {
  const inner = document.createElement('div');
  inner.className = 'card-face-text';
  inner.style.fontSize = getCardFontSize(text);
  inner.textContent = text;
  return inner;
}

export function renderPromptWithBlanks(container: HTMLElement, promptText: string): void {
  container.textContent = '';
  const parts = promptText.split('___');
  parts.forEach((part, index) => {
    if (part) {
      container.appendChild(document.createTextNode(part));
    }
    if (index < parts.length - 1) {
      const blank = document.createElement('span');
      blank.className = 'prompt-blank';
      blank.textContent = '______';
      container.appendChild(blank);
    }
  });
}

export function renderPromptWithAnswer(
  container: HTMLElement,
  promptText: string,
  answerText: string
): void {
  container.textContent = '';
  const cleanAnswer = answerText.trim().replace(/[.!?]+$/, '');
  const parts = promptText.split('___');
  if (parts.length <= 1) {
    container.appendChild(document.createTextNode(`${promptText} `));
    const pill = document.createElement('span');
    pill.className = 'prompt-answer-pill';
    pill.textContent = cleanAnswer || answerText;
    container.appendChild(pill);
    return;
  }

  parts.forEach((part, index) => {
    if (part) {
      container.appendChild(document.createTextNode(part));
    }
    if (index < parts.length - 1) {
      const pill = document.createElement('span');
      pill.className = 'prompt-answer-pill';
      pill.textContent = cleanAnswer || answerText;
      container.appendChild(pill);
    }
  });
}

export function getWinnerKey(
  submittedBy: string | undefined,
  value: string | undefined,
  judgeId: string | null | undefined
): string {
  return `${submittedBy ?? ''}|${value ?? ''}|${judgeId ?? ''}`;
}

export function launchConfetti(count = 28): void {
  const colors = ['#14b8a6', '#ff6b4a', '#fbbf24', '#a78bfa', '#38bdf8', '#f472b6'];
  const container = document.createElement('div');
  container.className = 'confetti-layer';
  container.setAttribute('aria-hidden', 'true');

  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    const left = Math.random() * 100;
    const delay = Math.random() * 0.45;
    const duration = 2.0 + Math.random() * 1.4;
    const drift = (Math.random() - 0.5) * 140;
    const color = colors[i % colors.length] ?? '#fbbf24';
    const size = 7 + Math.random() * 7;

    piece.style.left = `${left}%`;
    piece.style.backgroundColor = color;
    piece.style.width = `${size}px`;
    piece.style.height = `${size * 0.55}px`;
    piece.style.animationDelay = `${delay}s`;
    piece.style.animationDuration = `${duration}s`;
    piece.style.setProperty('--drift', `${drift}px`);
    container.appendChild(piece);
  }

  document.body.appendChild(container);
  window.setTimeout(() => {
    container.remove();
  }, 4200);
}
