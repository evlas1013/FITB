import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        sender: resolve(__dirname, 'sender.html'),
        receiver: resolve(__dirname, 'receiver.html'),
        deckEditor: resolve(__dirname, 'DeckEditor.html'),
        settings: resolve(__dirname, 'settings.html'),
      },
    },
  },
});
