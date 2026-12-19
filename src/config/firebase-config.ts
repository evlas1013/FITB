import type { FirebaseOptions } from 'firebase/app';
import type { Card } from '../types/game';

export const firebaseConfig: FirebaseOptions = {
  apiKey: 'AIzaSyDGHq8NN_-RkNoexyZ1blcPTz6_bB1yCVk',
  authDomain: 'fillintheblank-88ae8.firebaseapp.com',
  projectId: 'fillintheblank-88ae8',
  storageBucket: 'fillintheblank-88ae8.firebasestorage.app',
  messagingSenderId: '861622126111',
  appId: '1:861622126111:web:1fdbeccf5b8bdef666f72a',
  measurementId: 'G-S99GGXC0V0',
};

export const APP_ID = firebaseConfig.projectId ?? 'fillintheblank-88ae8';
export const PUBLIC_BASE_URL = 'https://fitb.fun';
export const CAST_APP_ID = '656381CD';
export const CAST_NAMESPACE = 'urn:x-cast:fun.fitb.game';
export const DEFAULT_DECK_ID = 'Default Cards';
export const HAND_SIZE = 5;
export const NEXT_ROUND_DELAY_SECONDS = 5;
export const EARLY_JUDGE_DELAY_SECONDS = 45;

export const DEFAULT_CARDS: Card[] = [
  { value: 'I really love it when I see ___.', type: 'call' },
  { value: 'A good book makes me feel ___.', type: 'call' },
  { value: 'The best way to spend a rainy Saturday is ___.', type: 'call' },
  { value: 'Nothing gets me going in the morning like a good ___.', type: 'call' },
  { value: "The one thing I can't live without is ___.", type: 'call' },
  { value: 'My secret talent is ___.', type: 'call' },
  { value: "I'm pretty sure my spirit animal is a ___.", type: 'call' },
  { value: 'The last movie that made me cry was ___.', type: 'call' },
  { value: 'If I could have any superpower, it would be ___.', type: 'call' },
  { value: 'My favorite late-night snack is ___.', type: 'call' },
  { value: "I'm currently binging on ___.", type: 'call' },
  { value: 'I once got into trouble for ___.', type: 'call' },
  { value: 'The most useful app on my phone is ___.', type: 'call' },
  { value: 'My dream vacation spot is ___.', type: 'call' },
  { value: 'The best concert I ever went to was ___.', type: 'call' },
  { value: "I've always wanted to learn how to ___.", type: 'call' },
  { value: 'My favorite sound in the world is ___.', type: 'call' },
  { value: "I'm a little bit embarrassed to admit that I love ___.", type: 'call' },
  { value: "The silliest thing I've ever bought is ___.", type: 'call' },
  { value: 'My greatest fear is ___.', type: 'call' },
  { value: "I'd like to thank my ___ for helping me get where I am today.", type: 'call' },
  { value: "The best advice I've ever received is ___.", type: 'call' },
  { value: 'My go-to karaoke song is ___.', type: 'call' },
  { value: 'The most surprising thing I\'ve ever eaten is ___.', type: 'call' },
  { value: 'a firetruck', type: 'response' },
  { value: 'a giant sloth in a tiny car', type: 'response' },
  { value: 'a spontaneous dance party', type: 'response' },
  { value: 'the smell of freshly baked bread', type: 'response' },
  { value: "my phone's alarm at 6 AM", type: 'response' },
  { value: 'a very aggressive squirrel', type: 'response' },
  { value: 'a perfectly ripe avocado', type: 'response' },
  { value: 'an existential crisis', type: 'response' },
  { value: 'the perfect temperature of a swimming pool', type: 'response' },
  { value: 'my questionable life choices', type: 'response' },
  { value: 'an entire bag of chips in one sitting', type: 'response' },
  { value: 'the sound of a microwave beeping', type: 'response' },
  { value: 'the feeling of socks on a hardwood floor', type: 'response' },
  { value: 'a perfectly roasted marshmallow', type: 'response' },
  { value: 'a really bad haircut', type: 'response' },
  { value: 'a pigeon wearing a tiny hat', type: 'response' },
  { value: 'the feeling of finding money in an old jacket', type: 'response' },
  { value: 'a motivational poster from the 90s', type: 'response' },
  { value: 'the perfect cup of coffee', type: 'response' },
  { value: 'a dramatic re-enactment of a terrible pun', type: 'response' },
  { value: 'my inner monologue', type: 'response' },
  { value: 'a surprisingly deep conversation', type: 'response' },
  { value: 'the collective groan of a family board game', type: 'response' },
  { value: 'a conspiracy theory about garden gnomes', type: 'response' },
  { value: 'an imaginary friend with a sensible financial plan', type: 'response' },
];
