// Einfaches Liniendiagramm als SVG mit Legende, Endbeschriftung und Fadenkreuz-Tooltip.

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = v => Math.round(v).toLocaleString('de-DE');

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

// cfg: { labels: [..], series: [{ name, color, values }], unit, threshold: { value, label }, yMax }
export function lineChart(host, cfg) {
  const W = Math.max(420, host.clientWidth || 700), H = 230;
  const m = { l: 52, r: 96, t: 24, b: 26 };
  const n = cfg.labels.length;
  let top = cfg.yMax || 0;
  for (const s of cfg.series) for (const v of s.values) if (v > top) top = v;
  if (cfg.threshold) top = Math.max(top, cfg.threshold.value * 1.05);
  top = niceMax(top);
  const x = i => m.l + (W - m.l - m.r) * i / (n - 1);
  const y = v => m.t + (H - m.t - m.b) * (1 - Math.max(0, v) / top);
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const v = top * k / 4, yy = y(v);
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" class="ch-grid"/>`;
    g += `<text x="${m.l - 8}" y="${yy + 4}" text-anchor="end" class="ch-tick">${fmt(v)}</text>`;
  }
  const step = Math.ceil(n / 9);
  for (let i = 0; i < n; i += step) g += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" class="ch-tick">${esc(cfg.labels[i])}</text>`;
  if (cfg.threshold) {
    const yy = y(cfg.threshold.value);
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" class="ch-thr"/>`;
    g += `<text x="${m.l + 6}" y="${yy - 5}" class="ch-thr-label">${esc(cfg.threshold.label)}</text>`;
  }
  // Endbeschriftungen entzerren
  const ends = cfg.series.map(s => ({ s, y: y(s.values[n - 1]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  for (const s of cfg.series) {
    const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`;
    g += `<circle cx="${x(n - 1)}" cy="${y(s.values[n - 1])}" r="3.5" fill="${s.color}" class="ch-end"/>`;
  }
  for (const e of ends) g += `<text x="${W - m.r + 8}" y="${e.y + 4}" class="ch-label">${esc(e.s.name)}</text>`;
  g += `<text x="${m.l - 8}" y="${m.t - 12}" class="ch-tick" text-anchor="end">${esc(cfg.unit)}</text>`;
  g += `<g class="ch-cross" visibility="hidden"><line y1="${m.t}" y2="${H - m.b}" class="ch-cross-line"/>${cfg.series.map(s => `<circle r="4" fill="${s.color}" class="ch-end"/>`).join('')}</g>`;

  const legend = cfg.series.map(s => `<span class="ch-key"><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('');
  host.innerHTML = `<div class="ch-legend">${legend}</div><div class="ch-plot"><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(cfg.title)}">${g}</svg><div class="ch-tip" hidden></div></div>`;

  const svg = host.querySelector('svg'), tip = host.querySelector('.ch-tip'), cross = host.querySelector('.ch-cross');
  const plot = host.querySelector('.ch-plot');
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) * W / r.width;
    const i = Math.max(0, Math.min(n - 1, Math.round((px - m.l) / (W - m.l - m.r) * (n - 1))));
    cross.setAttribute('visibility', 'visible');
    cross.querySelector('line').setAttribute('x1', x(i));
    cross.querySelector('line').setAttribute('x2', x(i));
    cross.querySelectorAll('circle').forEach((c, k) => { c.setAttribute('cx', x(i)); c.setAttribute('cy', y(cfg.series[k].values[i])); });
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(cfg.labels[i])} Uhr</b>` + cfg.series.map(s =>
      `<div><i style="background:${s.color}"></i>${esc(s.name)}<span>${fmt(s.values[i])} ${esc(cfg.unit)}</span></div>`).join('');
    const left = x(i) * r.width / W;
    tip.style.left = Math.min(Math.max(8, left + 12), plot.clientWidth - tip.offsetWidth - 8) + 'px';
  };
  plot.addEventListener('pointermove', move);
  plot.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}
