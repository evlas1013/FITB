export type CardType = 'call' | 'response';

export interface Card {
  value: string;
  type: CardType;
}

export interface SubmittedCard {
  value: string;
  type?: CardType;
  submittedBy: string;
}

export interface PlayerEntry {
  userName: string;
  score: number;
}

export type PlayersMap = Record<string, PlayerEntry>;

export interface GameState {
  players: PlayersMap;
  currentJudgeId: string | null;
  judgeQueue?: string[];
  currentCallCard: Card | null;
  cardsInPlay: SubmittedCard[];
  winningCard: SubmittedCard | null;
  earlyJudgingUnlocked?: boolean;
  CallDraw?: string[];
  ResponseDraw?: string[];
  callDeck?: string[];
  responseDeck?: string[];
  discardedCalls?: string[];
  discardedResponses?: string[];
}

export interface GameDeckSettings {
  responseDecks: string[];
  callDecks: string[];
}

export interface DeckDocument {
  cards: Card[];
}

export interface NameComponents {
  values: string[];
}

export interface UserProfile {
  userName: string;
  score?: number;
}

export interface PlayerHandDocument {
  hand: Card[];
}

export interface CastSyncMessage {
  type: 'SYNC_GAME';
  gameId: string;
  senderUserId: string | null;
}

export interface CastReceiverEventMessage {
  type: 'RECEIVER_STATE' | 'GAME_SYNCED' | 'ROUND_WINNER';
  gameId: string;
  winnerName?: string;
}

export type CastCustomMessage = CastSyncMessage | CastReceiverEventMessage;
