import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** Versão da página de vendas para o servidor (arquivo único, sem depender de node_modules em produção). */
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  ssr: { noExternal: true },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    ssr: 'src/landing-ssr.tsx', outDir: 'dist-ssr', emptyOutDir: true, sourcemap: false, minify: true, target: 'node22',
    rollupOptions: { output: { entryFileNames: 'landing.js', inlineDynamicImports: true } },
  },
});
