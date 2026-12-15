import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

const VIRTUAL_VEHICLES_ID = 'virtual:can-do-vehicles';
const RESOLVED_VIRTUAL_VEHICLES_ID = '\0' + VIRTUAL_VEHICLES_ID;

function canDoVehiclesPlugin(): Plugin {
  const catalogPath = path.resolve(__dirname, '../catalog/can_do_catalog.json');
  return {
    name: 'can-do-vehicles-virtual',
    resolveId(id) {
      if (id === VIRTUAL_VEHICLES_ID) {
        return RESOLVED_VIRTUAL_VEHICLES_ID;
      }
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_VEHICLES_ID) {
        this.addWatchFile(catalogPath);
        const raw = fs.readFileSync(catalogPath, 'utf-8');
        const parsed = JSON.parse(raw);
        const catalogVersion = typeof parsed.can_do_version === 'string' ? parsed.can_do_version : 'unknown';
        const vehicles = Array.isArray(parsed.vehicles) ? parsed.vehicles : [];
        return `export const catalogVersion = ${JSON.stringify(catalogVersion)};\nexport const vehicles = ${JSON.stringify(vehicles)};\n`;
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@frontend': path.resolve(__dirname, '../frontend/src'),
    },
  },
  server: {
    fs: {
      allow: ['..'],
    },
  },
  plugins: [react(), tailwindcss(), canDoVehiclesPlugin()],
});
