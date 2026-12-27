/**
 * Bokilla – Canvas Wheel of Fortune ("Lykkehjul") for picking the next unread book.
 * Supports candidate filtering, theme-aware colors, reduced motion, and spin callback.
 */

import { getDisplayTitle } from './normalize.js';

export function buildWheelCandidates(books, { mode = 'all', vibeBooks = null, maxSlices = 10 } = {}) {
  let pool = books.filter((b) => {
    if (b.isRead) return false;
    const rs = (b.readStatus || '').toLowerCase();
    if (rs === 'ikke lest ferdig (dnf)' || rs === 'leser nå' || rs === 'på pause') return false;
    const os = (b.ownerStatus || '').toLowerCase();
    if (os === 'utlånt' || os === 'gitt bort' || os === 'returnert / fjernet' || os === 'ønskeliste') return false;
    return b.isPhysicalFormat;
  });

  if (mode === 'table') {
    pool = pool.filter((b) => b.onReadingTable);
  } else if (mode === 'short') {
    pool = pool.filter((b) => b.pages && b.pages <= 250);
  } else if (mode === 'partner') {
    const partnerRead = pool.filter((b) => b.partner?.isRead);
    const highRated = partnerRead.filter((b) => b.partner.rating !== null && b.partner.rating >= 4);
    pool = highRated.length >= 3 ? highRated : partnerRead;
  } else if (mode === 'vibe' && Array.isArray(vibeBooks) && vibeBooks.length) {
    const vibeSet = new Set(vibeBooks.map((b) => b.nr));
    pool = pool.filter((b) => vibeSet.has(b.nr));
  }

  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return { totalPool: pool.length, slices: copy.slice(0, maxSlices) };
}

export class BookWheel {
  constructor(canvas, onResult) {
    this.canvas = canvas;
    this.onResult = onResult;
    this.items = [];
    this.angle = 0;
    this.spinning = false;
    this.rafId = null;
  }

  setItems(items) {
    this.items = items || [];
    this.draw();
  }

  getSliceColors() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return dark
      ? ['#265B4A', '#8D4936', '#334C5C', '#70495C', '#8C6E2E', '#3E5B4C']
      : ['#186B52', '#C2593F', '#3E5B6B', '#7C4D63', '#B88D2E', '#2F5243'];
  }

  draw() {
    const canvas = this.canvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(cx, cy) - 10;

    ctx.clearRect(0, 0, w, h);

    if (!this.items.length) {
      ctx.fillStyle = '#888';
      ctx.font = '14px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Ingen bøker i dette utvalget', cx, cy);
      return;
    }

    const n = this.items.length;
    const arc = (Math.PI * 2) / n;
    const colors = this.getSliceColors();

    for (let i = 0; i < n; i++) {
      const start = this.angle + i * arc;
      const end = start + arc;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, start, end);
      ctx.closePath();
      ctx.fillStyle = colors[i % colors.length];
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(start + arc / 2);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#FCFBF7';
      ctx.font = '600 11.5px "Plus Jakarta Sans", sans-serif';
      const title = getDisplayTitle(this.items[i]);
      const label = title.length > 20 ? `${title.slice(0, 19)}…` : title;
      ctx.fillText(label, r - 14, 4);
      ctx.restore();
    }

    // Center hub
    ctx.beginPath();
    ctx.arc(cx, cy, 18, 0, Math.PI * 2);
    ctx.fillStyle = '#FCFBF7';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  spin() {
    if (this.spinning || !this.items.length) return;
    const n = this.items.length;
    const arc = (Math.PI * 2) / n;
    const winnerIdx = Math.floor(Math.random() * n);

    // Pointer is at top (-Math.PI / 2). Align center of winnerIdx under pointer.
    const targetSliceCenter = -Math.PI / 2 - (winnerIdx + 0.5) * arc;
    const extraSpins = Math.PI * 2 * (5 + Math.floor(Math.random() * 3));
    const currentMod = ((this.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const targetMod = ((targetSliceCenter % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    let delta = targetMod - currentMod;
    if (delta <= 0) delta += Math.PI * 2;
    const totalDelta = extraSpins + delta;
    const startAngle = this.angle;

    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced) {
      this.angle = startAngle + totalDelta;
      this.draw();
      if (this.onResult) this.onResult(this.items[winnerIdx]);
      return;
    }

    this.spinning = true;
    const duration = 3400;
    const startTime = performance.now();

    const tick = (now) => {
      const t = Math.min(1, (now - startTime) / duration);
      // Cubic ease-out
      const ease = 1 - Math.pow(1 - t, 3);
      this.angle = startAngle + totalDelta * ease;
      this.draw();
      if (t < 1) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.spinning = false;
        if (this.onResult) this.onResult(this.items[winnerIdx]);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
