import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: [
        { find: '@', replacement: path.resolve(process.cwd(), 'src') },
        { find: 'next/link', replacement: path.resolve(process.cwd(), 'src/lib/shared/Link.jsx') },
        { find: 'next/navigation', replacement: path.resolve(process.cwd(), 'src/lib/shared/navigation.js') },
        { find: 'next-auth/react', replacement: path.resolve(process.cwd(), 'src/lib/shared/auth.jsx') }
      ]
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      strictPort: true,
      proxy: {
        '/api': {
          target: env.VITE_BACKEND_ORIGIN || 'http://127.0.0.1:8080',
          changeOrigin: true
        }
      }
    },
    preview: { host: '0.0.0.0', port: 3000, strictPort: true }
  };
});
