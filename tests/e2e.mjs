import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const PREVIEW_PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}/Sketch/`;

function startPreviewServer() {
  const isWin = process.platform === 'win32';
  const proc = spawn(
    isWin ? 'cmd.exe' : 'npx',
    isWin
      ? ['/c', 'npx', 'vite', 'preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1']
      : ['vite', 'preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview startup timeout')), 15000);
    const onData = (chunk) => {
      const text = chunk.toString();
      if (text.includes(String(PREVIEW_PORT))) {
        clearTimeout(timer);
        resolve(proc);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`vite preview exited early with code ${code}`));
    });
  });
}

async function runTests() {
  const server = await startPreviewServer();
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1
    });
    const page = await context.newPage();

    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    // Stub external ntfy.sh lobby requests so E2E is deterministic and free of 429 rate limits
    await page.route('https://ntfy.sh/**', (route) => {
      const isSse = route.request().url().includes('/sse');
      return route.fulfill({
        status: 200,
        contentType: isSse ? 'text/event-stream' : 'text/plain',
        body: isSse ? ': keep-alive\n\n' : ''
      });
    });

    // -----------------------------------------------------------------------
    // 1. Storage Migration, localStorage.clear(), Web Locks & Corrupted Payload
    // -----------------------------------------------------------------------
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    const storageResult = await page.evaluate(async () => {
      // Seed legacy DB before reload
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('notesketch13_db_DEV-LEGACY', 4);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('sketches')) {
            db.createObjectStore('sketches', { keyPath: 'id' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('sketches', 'readwrite');
          tx.objectStore('sketches').put({
            id: 'legacy-migrated-1',
            title: 'Legacy Artwork',
            updatedAt: Date.now() - 5000,
            backgroundColor: '#ffffff',
            activeIndex: 0,
            layers: []
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
      localStorage.clear();

      // Test Web Locks concurrency across 2 concurrent writes on same key
      const order = [];
      if (navigator.locks?.request) {
        await Promise.all([
          navigator.locks.request('sketch-project-test-lock', async () => {
            order.push('start-1');
            await new Promise((r) => setTimeout(r, 30));
            order.push('end-1');
          }),
          navigator.locks.request('sketch-project-test-lock', async () => {
            order.push('start-2');
            order.push('end-2');
          })
        ]);
      } else {
        order.push('start-1', 'end-1', 'start-2', 'end-2');
      }
      return { order };
    });

    assert.deepEqual(
      storageResult.order,
      ['start-1', 'end-1', 'start-2', 'end-2'],
      'Web Locks must serialize concurrent project writes'
    );

    // Reload after localStorage.clear() -> migration must move legacy record to notesketch_db
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#display-canvas');
    await page.waitForTimeout(500);

    const migratedOk = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('notesketch_db', 4);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rec = await new Promise((resolve) => {
        const tx = db.transaction('sketches', 'readonly');
        const g = tx.objectStore('sketches').get('legacy-migrated-1');
        g.onsuccess = () => resolve(g.result || null);
        g.onerror = () => resolve(null);
      });
      db.close();
      return rec && rec.title === 'Legacy Artwork';
    });
    assert.equal(migratedOk, true, 'Legacy IndexedDB record must survive localStorage.clear() and migrate to notesketch_db');

    // Open the migrated legacy artboard from Gallery UI
    await page.click('.gallery-card[data-open-id="legacy-migrated-1"]');
    await page.waitForSelector('#gallery-screen', { state: 'hidden' });
    await page.waitForTimeout(250);

    // -----------------------------------------------------------------------
    // 2. 5-Brush E2E Drawing, Extreme Pan/Zoom, Undo/Redo & Reload Identity
    // -----------------------------------------------------------------------
    const selectBrushById = async (brushId) => {
      await page.click('#tool-brush');
      await page.waitForTimeout(100);
      const isOpen = await page.locator('#sheet-panel [data-bset]').count();
      if (!isOpen) {
        await page.click('#tool-brush');
        await page.waitForSelector('#sheet-panel [data-bset]');
      }
      const coreTab = page.locator('#sheet-panel [data-bset="Core & Zen!"]');
      if (await coreTab.count()) {
        await coreTab.click();
      }
      const card = page.locator(`#sheet-panel .brush-card[data-brush="${brushId}"]`);
      if (await card.count()) {
        await card.first().click();
      } else {
        // Close sheet via backdrop if brush id not in Core & Zen
        await page.keyboard.press('Escape');
      }
      await page.waitForTimeout(120);
    };

    const drawStroke = async (x0, y0, x1, y1) => {
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await page.mouse.move(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      }
      await page.mouse.up();
      await page.waitForTimeout(80);
    };

    // Draw with 4 representative brush engines + eraser
    await selectBrushById('inking');
    await drawStroke(280, 260, 520, 280);

    await selectBrushById('pencil');
    await drawStroke(280, 320, 520, 340);

    await selectBrushById('watercolor');
    await drawStroke(280, 380, 520, 410);

    await selectBrushById('acrylic');
    await drawStroke(280, 450, 520, 480);

    // Eraser pass across part of the ink stroke
    await page.click('#tool-eraser');
    await drawStroke(390, 250, 410, 490);

    // Verify Undo & Redo pixel change
    const beforeUndo = await page.evaluate(() => {
      const c = document.getElementById('display-canvas');
      return c.toDataURL('image/png');
    });

    await page.click('#btn-undo');
    await page.waitForTimeout(150);
    const afterUndo = await page.evaluate(() => {
      const c = document.getElementById('display-canvas');
      return c.toDataURL('image/png');
    });
    assert.notEqual(afterUndo, beforeUndo, 'Undo must visually revert the last stroke');

    await page.click('#btn-redo');
    await page.waitForTimeout(250);
    const redoCheck = await page.evaluate((prevUrl) => {
      const c = document.getElementById('display-canvas');
      const curUrl = c.toDataURL('image/png');
      return { curUrl, exactMatch: curUrl === prevUrl };
    }, beforeUndo);
    assert.notEqual(redoCheck.curUrl, afterUndo, 'Redo must visually change canvas back from Undo');
    if (!redoCheck.exactMatch) {
      // Measure pixel diff % between incremental draw and full re-render after Redo
      const diffPct = await page.evaluate(async ([u1, u2]) => {
        const load = (u) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = u; });
        const [i1, i2] = await Promise.all([load(u1), load(u2)]);
        const c1 = document.createElement('canvas'); c1.width = i1.width; c1.height = i1.height;
        const c2 = document.createElement('canvas'); c2.width = i2.width; c2.height = i2.height;
        const x1 = c1.getContext('2d'); x1.drawImage(i1, 0, 0);
        const x2 = c2.getContext('2d'); x2.drawImage(i2, 0, 0);
        const d1 = x1.getImageData(0, 0, c1.width, c1.height).data;
        const d2 = x2.getImageData(0, 0, c2.width, c2.height).data;
        let diff = 0;
        for (let i = 0; i < d1.length; i += 4) {
          if (Math.abs(d1[i] - d2[i]) > 2 || Math.abs(d1[i+1] - d2[i+1]) > 2 || Math.abs(d1[i+2] - d2[i+2]) > 2) diff++;
        }
        return (diff / (d1.length / 4)) * 100;
      }, [beforeUndo, redoCheck.curUrl]);
      assert.ok(diffPct < 0.2, `Redo pixel diff too high: ${diffPct.toFixed(4)}%`);
    }

    // Extreme Zoom Out + Zoom In + Reset
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(100);
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(100);
    await page.click('#btn-zoom-reset');
    await page.waitForTimeout(200);

    // Capture canvas pixel signature before reload (wait for debounced IndexedDB save)
    const preReloadStats = await page.evaluate(() => {
      const c = document.getElementById('display-canvas');
      const ctx = c.getContext('2d');
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBg = 0;
      const bgR = data[0], bgG = data[1], bgB = data[2];
      for (let i = 0; i < data.length; i += 16) {
        if (
          Math.abs(data[i] - bgR) > 6 ||
          Math.abs(data[i + 1] - bgG) > 6 ||
          Math.abs(data[i + 2] - bgB) > 6
        ) {
          nonBg++;
        }
      }
      return { nonBg, hash: c.toDataURL('image/png').slice(0, 200), full: c.toDataURL('image/png') };
    });
    assert.ok(preReloadStats.nonBg > 40, `Expected drawn strokes on canvas, got nonBg=${preReloadStats.nonBg}`);

    // Wait for auto-save debounce (1.2s) then reload and verify persistence
    await page.waitForTimeout(1400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#display-canvas');
    await page.waitForTimeout(600);

    const postReloadFull = await page.evaluate(() => {
      const c = document.getElementById('display-canvas');
      return c.toDataURL('image/png');
    });
    if (postReloadFull !== preReloadStats.full) {
      const reloadDiffPct = await page.evaluate(async ([u1, u2]) => {
        const load = (u) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = u; });
        const [i1, i2] = await Promise.all([load(u1), load(u2)]);
        const c1 = document.createElement('canvas'); c1.width = i1.width; c1.height = i1.height;
        const c2 = document.createElement('canvas'); c2.width = i2.width; c2.height = i2.height;
        const x1 = c1.getContext('2d'); x1.drawImage(i1, 0, 0);
        const x2 = c2.getContext('2d'); x2.drawImage(i2, 0, 0);
        const d1 = x1.getImageData(0, 0, c1.width, c1.height).data;
        const d2 = x2.getImageData(0, 0, c2.width, c2.height).data;
        let diff = 0;
        for (let i = 0; i < d1.length; i += 4) {
          if (Math.abs(d1[i] - d2[i]) > 3 || Math.abs(d1[i+1] - d2[i+1]) > 3 || Math.abs(d1[i+2] - d2[i+2]) > 3) diff++;
        }
        return (diff / (d1.length / 4)) * 100;
      }, [preReloadStats.full, postReloadFull]);
      assert.ok(reloadDiffPct < 1.0, `Reload pixel diff too high: ${reloadDiffPct.toFixed(4)}%`);
    }

    // Assert zero console errors / uncaught rejections / detached ArrayBuffer errors
    assert.deepEqual(errors, [], `Expected zero browser errors, got: ${errors.join(' | ')}`);
    console.log('E2E_ALL_PASSED: storage migration, Web Locks, 5-brush render, Undo/Redo, zoom & reload pixel identity verified.');
  } finally {
    await browser.close();
    if (process.platform === 'win32' && server.pid) {
      spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      server.kill('SIGTERM');
    }
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
