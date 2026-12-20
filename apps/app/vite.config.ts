import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { local } from '@repo/config';

export default defineConfig({
    mode: process.env.APP_ENV === 'remote' ? 'remote' : undefined,
    preview: { port: local.app },
    resolve: {
        dedupe: ['react', 'react-dom'],
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
        },
    },
    // Bundle shared UI dependencies so SSR also uses the platform's React instance.
    ssr: { noExternal: ['@repo/design-system', 'motion', 'framer-motion', '@untitledui/icons', '@base-ui/react'] },
    plugins: [tailwindcss(), tanstackStart({ spa: { enabled: true } }), viteReact()],
    server: {
        host: process.env.APP_ENV === 'remote' ? '0.0.0.0' : local.host,
        port: local.app,
        strictPort: true,
        // Keep local credentials and inference artifacts outside Vite's workspace access.
        fs: { allow: ['.', '../../packages', '../../node_modules'] },
    },
});
