import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

function devServiceWorkerCleanupPlugin(): Plugin {
  return {
    name: 'dev-sw-cleanup',
    apply: 'serve',
    transformIndexHtml() {
      return [
        {
          tag: 'script',
          injectTo: 'head-prepend',
          children: `(function(){try{if(typeof navigator!=='undefined'&&'serviceWorker'in navigator){var hadController=!!navigator.serviceWorker.controller;navigator.serviceWorker.getRegistrations().then(function(regs){if(!regs||!regs.length)return;return Promise.all(regs.map(function(r){return r.unregister();})).then(function(){if('caches'in window){return caches.keys().then(function(keys){return Promise.all(keys.map(function(k){return caches.delete(k);}));});}}).then(function(){if(hadController&&typeof sessionStorage!=='undefined'&&!sessionStorage.getItem('__idstudio_dev_sw_cleaned')){sessionStorage.setItem('__idstudio_dev_sw_cleaned','1');window.location.reload();}});}).catch(function(){});}}catch(e){}})();`,
        },
      ];
    },
  };
}

export default defineConfig(() => {
  return {
    base: './',
    plugins: [devServiceWorkerCleanupPlugin(), react(), tailwindcss()],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
      ],
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        '@capacitor/core',
        '@capacitor/filesystem',
        '@capacitor/share',
        'exceljs',
        'html5-qrcode',
        'jsbarcode',
        'jspdf',
        'jspdf-autotable',
        'jszip',
        'lucide-react',
        'papaparse',
        'recharts',
        'xlsx',
      ],
    },
    server: {
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
