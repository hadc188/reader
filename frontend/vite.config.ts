import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import pkg from './package.json'

export default defineConfig({
  plugins: [vue()],
  define: {
    __APP_VERSION__: JSON.stringify(`v${pkg.version}`),
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/src/utils/chinese.js') || id.includes('node_modules/opencc-js')) {
            return 'chinese-convert'
          }
          // echarts 与 pdfjs 交给 Vite 按动态导入自然拆块，避免进入首屏预加载。
          if (
            id.includes('node_modules/echarts')
            || id.includes('node_modules/zrender')
            || id.includes('node_modules/pdfjs-dist')
          ) {
            return undefined
          }
          if (id.includes('node_modules/vue') || id.includes('node_modules/pinia') || id.includes('node_modules/vue-router')) {
            return 'vendor-core'
          }
          if (id.includes('node_modules')) {
            return 'vendor-misc'
          }
        },
      },
    },
  },
})
