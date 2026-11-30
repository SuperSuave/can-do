import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  let pkgVersion = '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'));
    pkgVersion = pkg.version || '';
  } catch {}
  const appVersion = process.env.VITE_APP_VERSION || pkgVersion || 'unknown';

  return {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __CAN_DO_VERSION__: JSON.stringify(appVersion),
    },

    // 1. Relative base path so it resolves cleanly when served directly by ESP32 IP or mDNS and GitHub Pages
    base: './',

    // 2. Output to standard frontend/dist for GitHub Pages
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          entryFileNames: '[name]-[hash:6].js',
          chunkFileNames: '[hash:8].js',
          assetFileNames: '[name]-[hash:6].[ext]',
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              if (
                id.includes('node_modules/react/') ||
                id.includes('node_modules/react-dom/') ||
                id.includes('node_modules/scheduler/') ||
                id.includes('@react-aria') ||
                id.includes('@react-stately') ||
                id.includes('@internationalized')
              ) {
                return 'vendor-react';
              }
              return 'vendor-heroui';
            }
            if (
              id.includes('/components/OnboardingWizardModal') ||
              id.includes('/components/CatalogHealthModal') ||
              id.includes('/components/CategoryManagerModal') ||
              id.includes('/components/ExportModal') ||
              id.includes('/components/ImportModal') ||
              id.includes('/components/ContributeModal')
            ) {
              return 'app-modals';
            }
          },
        },
      },
    },

    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'serve-root-catalog',
        configureServer(server) {
          const devSystemState = {
            automations_enabled: true,
            sniffer_mode: false,
            hardware_listen_only: false,
            gvret_clients: 0,
          };

          server.middlewares.use((req, res, next) => {
            const cleanUrl = (req.url || '').split('?')[0];
            const method = req.method || 'GET';

            if (
              cleanUrl === '/catalog' ||
              cleanUrl === '/catalog/' ||
              cleanUrl === '/catalog/can_do_catalog.json' ||
              cleanUrl === '/can-do/catalog' ||
              cleanUrl === '/can-do/catalog/can_do_catalog.json' ||
              cleanUrl === '/CAN-Do-Message-Catalog/catalog' ||
              cleanUrl === '/CAN-Do-Message-Catalog/catalog/can_do_catalog.json' ||
              cleanUrl === '/catalog.json' ||
              cleanUrl === '/api/catalog'
            ) {
              const catalogFile = path.resolve(__dirname, '../catalog/can_do_catalog.json');
              if (fs.existsSync(catalogFile)) {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Cache-Control', 'no-cache');
                return res.end(fs.readFileSync(catalogFile, 'utf-8'));
              }
            }

            // Local development support for /api/preferences
            if (cleanUrl === '/api/preferences') {
              const prefFile = path.resolve(__dirname, '../firmware/data/preferences.json');
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');

              if (method === 'GET') {
                if (fs.existsSync(prefFile)) {
                  return res.end(fs.readFileSync(prefFile, 'utf-8'));
                }
                return res.end(JSON.stringify({ onboarding_completed: false }));
              }

              if (method === 'POST') {
                let body = '';
                req.on('data', chunk => {
                  body += chunk;
                });
                req.on('end', () => {
                  try {
                    const parsed = JSON.parse(body || '{}');
                    const dir = path.dirname(prefFile);
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    fs.writeFileSync(prefFile, JSON.stringify(parsed, null, 2), 'utf-8');
                    res.statusCode = 200;
                    return res.end(JSON.stringify({ status: 'ok' }));
                  } catch (err: any) {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
                  }
                });
                return;
              }
            }

            // Local development support for /api/automations (GET/POST)
            if (cleanUrl === '/api/automations') {
              const autoDataFile = path.resolve(__dirname, '../firmware/data/automations.json');
              const autoRepoFile = path.resolve(__dirname, '../firmware/automations.json');
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');

              if (method === 'GET') {
                const sourceFile = fs.existsSync(autoDataFile)
                  ? autoDataFile
                  : fs.existsSync(autoRepoFile)
                    ? autoRepoFile
                    : null;
                if (sourceFile) {
                  return res.end(fs.readFileSync(sourceFile, 'utf-8'));
                }
                return res.end(JSON.stringify({
                  settings: {
                    vehicle_model: 'all_egmp',
                    unit_system: 'imperial',
                    can_do_version: appVersion
                  },
                  rules: []
                }));
              }

              if (method === 'POST') {
                let body = '';
                req.on('data', chunk => {
                  body += chunk;
                });
                req.on('end', () => {
                  try {
                    const parsed = JSON.parse(body || '{}');
                    const dir = path.dirname(autoDataFile);
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    fs.writeFileSync(autoDataFile, JSON.stringify(parsed), 'utf-8');
                    res.statusCode = 200;
                    return res.end(JSON.stringify({
                      status: 'ok',
                      message: 'Automations saved and hot-reloaded (dev mock).'
                    }));
                  } catch (err: any) {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
                  }
                });
                return;
              }
            }

            // Local development mock for /api/automations/test
            if (cleanUrl === '/api/automations/test') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              let body = '';
              req.on('data', chunk => {
                body += chunk;
              });
              req.on('end', () => {
                try {
                  const parsed = JSON.parse(body || '{}');
                  const mode = parsed?.mode || 'dry_run';
                  res.statusCode = 200;
                  if (mode === 'dry_run') {
                    return res.end(JSON.stringify({
                      status: 'ok',
                      passed: true,
                      message: 'All conditions passed (dev mock)'
                    }));
                  }
                  return res.end(JSON.stringify({
                    status: 'ok',
                    message: 'Live fire actions queued'
                  }));
                } catch (err: any) {
                  res.statusCode = 400;
                  return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
                }
              });
              return;
            }

            // Local development mock for /api/automations/diagnostics
            if (cleanUrl === '/api/automations/diagnostics' && method === 'GET') {
              const autoDataFile = path.resolve(__dirname, '../firmware/data/automations.json');
              const autoRepoFile = path.resolve(__dirname, '../firmware/automations.json');
              let rulesList: any[] = [];
              const sourceFile = fs.existsSync(autoDataFile)
                ? autoDataFile
                : fs.existsSync(autoRepoFile)
                  ? autoRepoFile
                  : null;
              if (sourceFile) {
                try {
                  const parsed = JSON.parse(fs.readFileSync(sourceFile, 'utf-8'));
                  rulesList = Array.isArray(parsed?.rules) ? parsed.rules : [];
                } catch {}
              }
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({
                automations_enabled: devSystemState.automations_enabled,
                rules: rulesList.map((r: any, idx: number) => ({
                  id: r.id,
                  name: r.name || r.id,
                  enabled: r.enabled !== false,
                  last_exec_ms: idx === 0 ? 120000 : 0,
                  last_exec_age_ms: idx === 0 ? 45000 : null,
                  last_exec_sec_ago: idx === 0 ? 45 : -1,
                  all_conditions_passed: (r.conditions || []).length === 0,
                  conditions: (r.conditions || []).map((c: any, cIdx: number) => ({
                    type: c.type || 'can_state',
                    passed: cIdx % 2 === 0,
                    can_id: c.can_id,
                    frame_seen: true,
                    current_byte: '0x00',
                  })),
                })),
              }));
            }

            // Local development mock for /api/can/bus_probe
            if (cleanUrl === '/api/can/bus_probe' && method === 'GET') {
              const prefFile = path.resolve(__dirname, '../firmware/data/preferences.json');
              let prefs: any = {};
              if (fs.existsSync(prefFile)) {
                try {
                  prefs = JSON.parse(fs.readFileSync(prefFile, 'utf-8'));
                } catch {}
              }
              const rawMitm = Boolean(prefs.mitm_bridge_enabled);
              const topo = prefs.can_topology || {
                can0: 'm_can',
                can1: rawMitm ? 'm_can' : 'none',
              };
              const can0Bus = topo.can0 || 'm_can';
              const can1Bus = topo.can1 || (rawMitm ? 'm_can' : 'none');
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({
                window_ms: 5000,
                mitm_bridge_enabled: rawMitm && can0Bus !== 'none' && can0Bus === can1Bus,
                can0: {
                  online: true,
                  fd_capable: false,
                  assigned_bus: can0Bus,
                  last_rx_age_ms: can0Bus === 'none' ? null : 42,
                  recent_frames: can0Bus === 'none' ? 0 : 240,
                  recent_ids: can0Bus === 'none' ? [] : ['0x130', '0x1AC', '0x386', '0x448', '0x593'],
                },
                can1: {
                  online: true,
                  fd_capable: true,
                  assigned_bus: can1Bus,
                  last_rx_age_ms: can1Bus === 'none' ? null : 58,
                  recent_frames: can1Bus === 'none' ? 0 : 120,
                  recent_ids: can1Bus === 'none' ? [] : (can1Bus === 'm_can' ? ['0x130', '0x448', '0x593'] : []),
                },
              }));
            }

            // Local development mock for /api/system/status and /api/system/control
            if (cleanUrl === '/api/system/status' && method === 'GET') {
              const prefFile = path.resolve(__dirname, '../firmware/data/preferences.json');
              let prefs: any = {};
              if (fs.existsSync(prefFile)) {
                try {
                  prefs = JSON.parse(fs.readFileSync(prefFile, 'utf-8'));
                } catch {}
              }
              const rawMitm = Boolean(prefs.mitm_bridge_enabled);
              const topo = prefs.can_topology || {
                can0: 'm_can',
                can1: rawMitm ? 'm_can' : 'none',
                mitm_vehicle_port: 0,
                phy_override: { can0: 'auto', can1: 'auto' },
              };
              const fdBuses = new Set(['c_can', 'e_can', 'g_can', 'p_can']);
              const resolveMode = (bus: string, ovr?: string) => {
                if (ovr === 'can_fd_500k_2m') return 'can_fd_500k_2m';
                if (ovr === 'classic_500k') return 'classic_500k';
                return fdBuses.has(bus) ? 'can_fd_500k_2m' : 'classic_500k';
              };
              const can0Bus = topo.can0 || 'm_can';
              const can1Bus = topo.can1 || (rawMitm ? 'm_can' : 'none');
              const can0TwaiGuard = fdBuses.has(can0Bus) || topo.phy_override?.can0 === 'can_fd_500k_2m';
              const mitmAllowed = can0Bus !== 'none' && can0Bus === can1Bus;

              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({
                device: 'WiCAN-EB-S3 (Dual CAN FD)',
                target: 'esp32s3',
                dual_can: true,
                device_id: 'can-do-dev',
                can_do_version: appVersion,
                automations_enabled: devSystemState.automations_enabled,
                sniffer_mode: devSystemState.sniffer_mode,
                hardware_listen_only: devSystemState.hardware_listen_only,
                mitm_bridge_enabled: rawMitm && mitmAllowed,
                gvret_clients: devSystemState.gvret_clients,
                power_tier: 'active',
                low_vbat_cutoff_volts: 11.8,
                vbat_volts: 12.6,
                free_heap: 1850000,
                internal_free_heap: 92000,
                uptime_sec: 3600,
                time_synced: true,
                system_time: new Date().toLocaleString(),
                epoch_time: Math.floor(Date.now() / 1000),
                ntp_server: 'pool.ntp.org',
                timezone: prefs.timezone || 'America/Los_Angeles',
                twai_state: 'running',
                tx_error_counter: 0,
                rx_error_counter: 0,
                rx_missed_count: 0,
                rx_overrun_count: 0,
                bus_error_count: 0,
                can0: {
                  online: true,
                  driver: 'twai',
                  fd_capable: false,
                  assigned_bus: can0Bus,
                  mode: 'classic_500k',
                  listen_only: can0TwaiGuard,
                  tec: 0,
                  rec: 0,
                  bus_off: false,
                  tx_fail: 0,
                  rx_overflow: 0,
                  last_rx_age_ms: can0Bus === 'none' ? null : 42,
                },
                can1: {
                  online: true,
                  driver: 'mcp2518fd',
                  fd_capable: true,
                  assigned_bus: can1Bus,
                  mode: resolveMode(can1Bus, topo.phy_override?.can1),
                  listen_only: false,
                  tec: 0,
                  rec: 0,
                  bus_off: false,
                  tx_fail: 0,
                  rx_overflow: 0,
                  last_rx_age_ms: can1Bus === 'none' ? null : 42,
                },
              }));
            }

            if (cleanUrl === '/api/system/control' && method === 'POST') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              let body = '';
              req.on('data', chunk => {
                body += chunk;
              });
              req.on('end', () => {
                try {
                  const parsed = JSON.parse(body || '{}');
                  const prefFile = path.resolve(__dirname, '../firmware/data/preferences.json');
                  let prefs: any = {};
                  if (fs.existsSync(prefFile)) {
                    try {
                      prefs = JSON.parse(fs.readFileSync(prefFile, 'utf-8'));
                    } catch {}
                  }
                  const wantMitm =
                    parsed?.action === 'toggle_mitm_bridge'
                      ? (typeof parsed.mitm_bridge_enabled === 'boolean' ? parsed.mitm_bridge_enabled : !prefs.mitm_bridge_enabled)
                      : (typeof parsed?.mitm_bridge_enabled === 'boolean' ? parsed.mitm_bridge_enabled : undefined);
                  if (wantMitm === true) {
                    const topo = prefs.can_topology || {
                      can0: 'm_can',
                      can1: prefs.mitm_bridge_enabled ? 'm_can' : 'none',
                    };
                    if (!topo.can0 || topo.can0 === 'none' || topo.can0 !== topo.can1) {
                      res.statusCode = 400;
                      return res.end(JSON.stringify({
                        status: 'error',
                        error: 'MITM bridge requires both CAN 0 and CAN 1 assigned to the same connected vehicle bus.',
                        message: 'MITM bridge requires both CAN 0 and CAN 1 assigned to the same connected vehicle bus.',
                      }));
                    }
                  }
                  if (parsed?.action === 'toggle_sniffer') {
                    if (typeof parsed.sniffer_mode === 'boolean') {
                      devSystemState.sniffer_mode = parsed.sniffer_mode;
                    } else {
                      devSystemState.sniffer_mode = !devSystemState.sniffer_mode;
                    }
                    if (typeof parsed.hardware_listen_only === 'boolean') {
                      devSystemState.hardware_listen_only = parsed.hardware_listen_only;
                    }
                  } else if (parsed?.action === 'set_hardware_listen_only') {
                    devSystemState.hardware_listen_only = Boolean(parsed.enabled);
                  } else if (parsed?.action === 'toggle_automations') {
                    if (typeof parsed.automations_enabled === 'boolean') {
                      devSystemState.automations_enabled = parsed.automations_enabled;
                    } else {
                      devSystemState.automations_enabled = !devSystemState.automations_enabled;
                    }
                  } else if (parsed?.action === 'disconnect_gvret') {
                    devSystemState.gvret_clients = 0;
                  }
                  res.statusCode = 200;
                  return res.end(JSON.stringify({ status: 'ok' }));
                } catch (err: any) {
                  res.statusCode = 400;
                  return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
                }
              });
              return;
            }

            // Local development mock for /api/wifi/status
            if (cleanUrl === '/api/wifi/status') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({
                sta_connected: true,
                sta_ssid: 'DevWiFi',
                sta_ip: '127.0.0.1',
                sta_gw: '127.0.0.1',
                sta_mask: '255.255.255.0',
                sta_rssi: -55,
                ap_active: false,
                ap_ssid: 'CAN-Do-Setup',
                ap_ip: '192.168.4.1',
                ap_clients: 0,
                ap_mode: 'auto'
              }));
            }

            // Local development mock for /api/command
            if (cleanUrl === '/api/command') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({ status: 'queued' }));
            }

            // Local development mock for /api/nav
            if (cleanUrl === '/api/nav') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              let body = '';
              req.on('data', chunk => {
                body += chunk;
              });
              req.on('end', () => {
                try {
                  const parsed = JSON.parse(body || '{}');
                  const isClear = parsed?.action === 'clear';
                  res.statusCode = 200;
                  return res.end(JSON.stringify({
                    status: 'ok',
                    message: isClear ? 'HUD navigation cleared' : 'HUD navigation updated'
                  }));
                } catch (err: any) {
                  res.statusCode = 400;
                  return res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
                }
              });
              return;
            }

            // Local development mock for /api/states
            if (cleanUrl === '/api/states') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify([]));
            }

            // Local development mock for /api/ble/status
            if (cleanUrl === '/api/ble/status') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({
                enabled: true,
                scanning: false,
                connected_device: null,
                paired_devices: [],
                discovered_devices: [],
                last_event: null,
                recent_events: [],
                beacon_targets: [],
                discovered_beacons: []
              }));
            }

            // Local development mock for /api/notify
            if (cleanUrl === '/api/notify') {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.statusCode = 200;
              return res.end(JSON.stringify({ status: 'ok' }));
            }

            next();
          });
        },
        generateBundle() {
          const catalogFile = path.resolve(__dirname, '../catalog/can_do_catalog.json');
          if (fs.existsSync(catalogFile)) {
            // Emit within dist bundle for GitHub Pages
            this.emitFile({
              type: 'asset',
              fileName: 'catalog/can_do_catalog.json',
              source: fs.readFileSync(catalogFile, 'utf-8'),
            });
            this.emitFile({
              type: 'asset',
              fileName: 'can_do_catalog.json',
              source: fs.readFileSync(catalogFile, 'utf-8'),
            });
          }
        },
        closeBundle() {
          const distDir = path.resolve(__dirname, 'dist');
          const dataDir = path.resolve(__dirname, '../firmware/data');
          const wwwDir = path.join(dataDir, 'www');

          // Stage in firmware/data/catalog.json (LittleFS root) - MINIFIED to fit 960KB LittleFS partition
          const catalogFile = path.resolve(__dirname, '../catalog/can_do_catalog.json');
          if (fs.existsSync(catalogFile)) {
            try {
              if (!fs.existsSync(dataDir)) {
                fs.mkdirSync(dataDir, { recursive: true });
              }
              const parsedCatalog = JSON.parse(fs.readFileSync(catalogFile, 'utf-8'));
              fs.writeFileSync(path.join(dataDir, 'catalog.json'), JSON.stringify(parsedCatalog), 'utf-8');
            } catch (e) {
              console.warn('[vite closeBundle] Warning copying catalog.json:', e);
            }
          }

          // Also copy automations.json if present in firmware (minified)
          const repoAuto = path.resolve(__dirname, '../firmware/automations.json');
          if (fs.existsSync(repoAuto)) {
            try {
              const parsedAuto = JSON.parse(fs.readFileSync(repoAuto, 'utf-8'));
              fs.writeFileSync(path.join(dataDir, 'automations.json'), JSON.stringify(parsedAuto), 'utf-8');
            } catch (e) {
              console.warn('[vite closeBundle] Warning copying automations.json:', e);
            }
          }

          // Ensure default preferences.json exists for LittleFS filesystem
          const prefFile = path.join(dataDir, 'preferences.json');
          if (!fs.existsSync(prefFile)) {
            try {
              fs.writeFileSync(prefFile, JSON.stringify({ onboarding_completed: false }, null, 2), 'utf-8');
            } catch (e) {
              console.warn('[vite closeBundle] Warning writing preferences.json:', e);
            }
          }

          if (!fs.existsSync(distDir)) return;

          // 1. Generate pre-gzipped (.gz) copies of text assets in dist
          const gzipExtensions = ['.html', '.js', '.css', '.json'];
          const gzipFilesRecursively = (dir: string) => {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
              const fullPath = path.join(dir, entry.name);
              if (entry.isDirectory()) {
                gzipFilesRecursively(fullPath);
              } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (gzipExtensions.includes(ext) && !entry.name.endsWith('.gz')) {
                  const content = fs.readFileSync(fullPath);
                  const compressed = zlib.gzipSync(content, { level: 9 });
                  fs.writeFileSync(`${fullPath}.gz`, compressed);
                }
              }
            }
          };
          gzipFilesRecursively(distDir);

          // 2. Prepare firmware/data/www
          if (!fs.existsSync(wwwDir)) {
            fs.mkdirSync(wwwDir, { recursive: true });
          } else {
            for (const file of fs.readdirSync(wwwDir)) {
              fs.rmSync(path.join(wwwDir, file), { recursive: true, force: true });
            }
          }

          // 3. Populate firmware/data/www with compact assets for LittleFS
          const copyCompactToWww = (srcDir: string, destDir: string) => {
            const entries = fs.readdirSync(srcDir, { withFileTypes: true });
            for (const entry of entries) {
              const srcPath = path.join(srcDir, entry.name);
              const destPath = path.join(destDir, entry.name);

              if (entry.isDirectory()) {
                // Skip copying the large catalog/ folder into www since it's already at /spiffs/catalog.json
                if (entry.name === 'catalog') continue;
                if (!fs.existsSync(destPath)) {
                  fs.mkdirSync(destPath, { recursive: true });
                }
                copyCompactToWww(srcPath, destPath);
              } else if (entry.isFile()) {
                // Skip duplicating can_do_catalog, .nojekyll, 404 fallback, or manifest.gz in www
                if (
                  entry.name.startsWith('can_do_catalog') ||
                  entry.name === '.nojekyll' ||
                  entry.name.startsWith('404') ||
                  entry.name === 'frontend_manifest.json.gz'
                ) continue;

                // Copy all .gz files for compressed assets
                if (entry.name.endsWith('.gz')) {
                  fs.copyFileSync(srcPath, destPath);
                } else {
                  // For assets without .gz (e.g. svg, nojekyll), or small files like index.html, copy raw
                  const hasGz = fs.existsSync(srcPath + '.gz');
                  if (!hasGz || entry.name === 'index.html') {
                    fs.copyFileSync(srcPath, destPath);
                  }
                }
              }
            }
          };

          copyCompactToWww(distDir, wwwDir);

          // Generate frontend_manifest.json so the browser can discover all LittleFS assets to update
          const manifestFiles: { name: string; path: string; size: number }[] = [];
          for (const fname of fs.readdirSync(wwwDir)) {
            if (fname.startsWith('.')) continue;
            const fpath = path.join(wwwDir, fname);
            const stats = fs.statSync(fpath);
            if (stats.isFile()) {
              manifestFiles.push({
                name: fname,
                path: `/spiffs/www/${fname}`,
                size: stats.size,
              });
            }
          }
          const manifestJson = JSON.stringify({
            version: appVersion,
            files: manifestFiles,
          }, null, 2);
          fs.writeFileSync(path.join(wwwDir, 'frontend_manifest.json'), manifestJson, 'utf-8');
          fs.writeFileSync(path.join(distDir, 'frontend_manifest.json'), manifestJson, 'utf-8');

          // Generate 404.html for GitHub Pages SPA routing fallback
          const indexPath = path.join(distDir, 'index.html');
          if (fs.existsSync(indexPath)) {
            fs.copyFileSync(indexPath, path.join(distDir, '404.html'));
          }
        },
      },
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react-dom/client'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'mqtt'
      ],
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      strictPort: true,
      allowedHosts: true,
      fs: {
        allow: [path.resolve(__dirname, '..')],
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
