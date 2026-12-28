import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const VIRTUAL_VEHICLES_ID = 'virtual:can-do-vehicles';
const RESOLVED_VIRTUAL_VEHICLES_ID = '\0' + VIRTUAL_VEHICLES_ID;
const VIRTUAL_CATALOG_ID = 'virtual:can-do-catalog';
const RESOLVED_VIRTUAL_CATALOG_ID = '\0' + VIRTUAL_CATALOG_ID;

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'));
const appVersion = typeof pkgJson.version === 'string' ? pkgJson.version : 'unknown';

function canDoVehiclesPlugin(): Plugin {
  const catalogPath = path.resolve(__dirname, '../catalog/can_do_catalog.json');
  return {
    name: 'can-do-vehicles-virtual',
    resolveId(id) {
      if (id === VIRTUAL_VEHICLES_ID) {
        return RESOLVED_VIRTUAL_VEHICLES_ID;
      }
      if (id === VIRTUAL_CATALOG_ID) {
        return RESOLVED_VIRTUAL_CATALOG_ID;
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
      if (id === RESOLVED_VIRTUAL_CATALOG_ID) {
        this.addWatchFile(catalogPath);
        const raw = fs.readFileSync(catalogPath, 'utf-8');
        const parsed = JSON.parse(raw);
        return `export const fullCatalog = ${JSON.stringify(parsed)};\n`;
      }
      return null;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const defaultAbrpApiKey = (
    process.env.ABRP_API_KEY ||
    process.env.VITE_ABRP_API_KEY ||
    env.ABRP_API_KEY ||
    env.VITE_ABRP_API_KEY ||
    ''
  ).trim();

  return {
    base: './',
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __CAN_DO_VERSION__: JSON.stringify(appVersion),
      __DEFAULT_ABRP_API_KEY__: JSON.stringify(defaultAbrpApiKey),
    },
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
  };
});
