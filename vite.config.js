import { defineConfig } from 'vite';

// relative base: the built model can be dropped under any path (e.g. /kyoto/ on the portal)
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 1200 },
});
