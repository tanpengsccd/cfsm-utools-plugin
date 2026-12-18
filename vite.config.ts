import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'utools-local-html',
      apply: 'build',
      // file:// 下模块和跨域请求会被拦截。经典脚本需等到 #root 解析完成。
      transformIndexHtml(html) {
        return html.replace('<script type="module"', '<script defer').replace(/ crossorigin\b/g, '');
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'chrome108',
    cssTarget: 'chrome108',
    outDir: 'dist',
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    emptyOutDir: true,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
      },
    },
  },
});
