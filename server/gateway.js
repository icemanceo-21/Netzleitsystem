// Gateway: IEC-104-Zentrale plus Webserver. Liefert die Bedienoberfläche aus, streamt das
// Prozessabbild an die Browser (Server-Sent Events) und nimmt Befehle entgegen.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Master } from './master.js';
import { STATIONS } from '../iec104/points.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATIC = /^\/(index\.html|style\.css|js\/[a-z0-9_-]+\.js)$/i;

export async function startGateway({ port = 8080, host = '127.0.0.1', links, simUrl = 'http://127.0.0.1:8104' } = {}) {
  links = links || STATIONS.map(s => ({ station: s.id, ca: s.ca, host: '127.0.0.1', port: s.port }));
  const master = new Master(links).start();
  const clients = new Set();

  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = req => new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 10000) { reject(new Error('Anfrage zu groß')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { reject(new Error('Ungültiges JSON')); } });
  });
  const push = msg => { const s = `data: ${JSON.stringify(msg)}\n\n`; for (const c of clients) c.write(s); };

  const timer = setInterval(() => { if (clients.size) push(master.drain()); else { master.changed.clear(); master.events = []; } }, 400);

  const server = http.createServer(async (req, res) => {
    const url = (req.url || '/').split('?')[0];
    try {
      if (req.method === 'GET' && url === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(master.snapshot())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'GET' && url === '/api/status') {
        return json(res, 200, { links: master.links.map(l => ({ station: l.station, ca: l.ca, host: l.host, port: l.port, up: l.up, interrogated: l.gi, rxI: l.rxI, txI: l.txI })), telegrams: master.telegrams.slice(-80), points: master.image.size });
      }
      if (req.method === 'POST' && url === '/api/switch') {
        const b = await readBody(req);
        try { await master.switchCommand(String(b.bay), String(b.dev), !!b.close); return json(res, 200, { ok: true }); }
        catch (e) { return json(res, 200, { ok: false, error: e.message }); }
      }
      if (req.method === 'POST' && url === '/api/setpoint') {
        const b = await readBody(req);
        try { await master.setpoint(String(b.unit), b.mode === 'hand' ? 'hand' : 'auto', Number(b.value)); return json(res, 200, { ok: true }); }
        catch (e) { return json(res, 200, { ok: false, error: e.message }); }
      }
      if (req.method === 'POST' && url === '/api/trainer') {
        const b = await readBody(req);
        try {
          const r = await fetch(simUrl + '/trainer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
          return json(res, 200, await r.json());
        } catch { return json(res, 200, { ok: false, error: 'Stationssimulator nicht erreichbar' }); }
      }
      if (req.method === 'GET') {
        const p = url === '/' ? '/index.html' : url;
        if (!STATIC.test(p)) return json(res, 404, { ok: false, error: 'Nicht gefunden' });
        let data = await fs.promises.readFile(path.join(ROOT, p));
        if (p === '/index.html') {
          // Der Oberfläche mitteilen, dass sie am Gateway hängt und nicht den eingebauten Simulator nutzt
          data = Buffer.from(data.toString('utf8').replace('<head>', '<head>\n<meta name="leitsystem-mode" content="iec104">'));
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
        return res.end(data);
      }
      json(res, 405, { ok: false, error: 'Methode nicht erlaubt' });
    } catch (e) {
      json(res, 500, { ok: false, error: String(e.message || e) });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });

  return {
    master, server, port: server.address().port,
    async close() {
      clearInterval(timer);
      for (const c of clients) c.end();
      master.stop();
      await new Promise(r => server.close(r));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const gw = await startGateway({ port: Number(process.env.PORT) || 8080, simUrl: process.env.SIM_URL || 'http://127.0.0.1:8104' });
  console.log(`Gateway läuft: Leitstand auf http://127.0.0.1:${gw.port}, IEC-104-Zentrale mit ${gw.master.links.length} Verbindungen`);
}
