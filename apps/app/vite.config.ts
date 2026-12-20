import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { local } from '@repo/config';

export default defineConfig({
    define: { 'import.meta.env.PIRTO_ENV': JSON.stringify(process.env.PIRTO_ENV ?? null) },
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
        host: local.host,
        port: local.app,
        strictPort: true,
        // Keep local credentials and inference artifacts outside Vite's workspace access.
        fs: { allow: ['.', '../../packages', '../../node_modules'] },
    },
});
