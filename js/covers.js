/**
 * Bokilla – Cover renderer with lazy image loading & bespoke cloth-bound typographic SVG fallback.
 * Never displays broken image icons or Open Library 1×1 transparent pixels.
 */

import { getDisplayTitle } from './normalize.js';

const GENRE_PALETTES = {
  'roman': { bg: '#2B4C43', fg: '#F4EDE0', accent: '#D8A657' },
  'noveller': { bg: '#3E5245', fg: '#F5EFE3', accent: '#D98E6F' },
  'lyrikk': { bg: '#6C3D4A', fg: '#F6EFE6', accent: '#E0BA7B' },
  'dramatikk': { bg: '#4E3B4E', fg: '#F5EEF0', accent: '#D4A564' },
  'filosofi & teori': { bg: '#2E3B55', fg: '#EEF0F4', accent: '#C8A464' },
  'sakprosa': { bg: '#7A4633', fg: '#F8EFE6', accent: '#E3C288' },
  'kunst & arkitektur': { bg: '#213B38', fg: '#F6F0E4', accent: '#D67B5A' },
  'tegneserie': { bg: '#9B4635', fg: '#FAF0E6', accent: '#F2C96B' },
  'reiseguide': { bg: '#3D5F66', fg: '#F3F2EC', accent: '#E2B86B' },
  'språk & oppslagsverk': { bg: '#4B4B3F', fg: '#F4F1E8', accent: '#C9A86A' },
};

const DEFAULT_PALETTE = { bg: '#2F453E', fg: '#F5F0E6', accent: '#C59B38' };

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLines(text, maxChars = 15, maxLines = 4) {
  const raw = String(text || '').trim();
  if (!raw) return ['Ukjent'];
  // Handle space-less CJK or very long single-token titles by chunking
  const words = raw.includes(' ')
    ? raw.split(/\s+/).filter(Boolean)
    : raw.match(new RegExp(`.{1,${maxChars}}`, 'g')) || [raw];
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(' ');
        cur = rest.length > maxChars ? `${rest.slice(0, maxChars - 1)}…` : rest;
        break;
      }
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

export function getPaletteForBook(book) {
  const key = (book.genre || '').trim().toLowerCase();
  const base = GENRE_PALETTES[key] || DEFAULT_PALETTE;
  // Tiny subtle shade shift per title for visual variety
  const h = hashString(`${book.originalTitle}|${book.author}`);
  const variants = [0, 8, -8, 14];
  const shift = variants[h % variants.length];
  return { ...base, bg: shiftHex(base.bg, shift) };
}

function shiftHex(hex, delta) {
  const num = parseInt(hex.slice(1), 16);
  const clamp = (v) => Math.max(15, Math.min(240, v));
  const r = clamp((num >> 16) + delta);
  const g = clamp(((num >> 8) & 0xff) + delta);
  const b = clamp((num & 0xff) + delta);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export function createClothCoverSVG(book) {
  const pal = getPaletteForBook(book);
  const title = getDisplayTitle(book);
  const author = (book.author || book.authorSorted || '').split(';')[0].trim();
  const titleLines = wrapLines(title, 15, 4);
  const authorShort = author.length > 22 ? `${author.slice(0, 21)}…` : author;
  const year = book.year ? String(book.year) : '';
  const genreLabel = (book.genre || '').slice(0, 18);

  const titleYStart = titleLines.length <= 2 ? 128 : 112;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="108" y="${titleYStart + idx * 24}" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-size="18.5" font-weight="600" fill="${pal.fg}">${escapeXml(line)}</text>`
    )
    .join('');

  return `<svg class="cloth-cover-svg" viewBox="0 0 200 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(title)}">
    <rect width="200" height="300" rx="4" fill="${pal.bg}"/>
    <rect x="0" y="0" width="16" height="300" fill="#000" fill-opacity="0.22"/>
    <line x1="16" y1="0" x2="16" y2="300" stroke="#fff" stroke-opacity="0.14" stroke-width="1"/>
    <rect x="28" y="22" width="154" height="256" rx="2" fill="none" stroke="${pal.accent}" stroke-opacity="0.58" stroke-width="1.2"/>
    <rect x="33" y="27" width="144" height="246" rx="1" fill="none" stroke="${pal.accent}" stroke-opacity="0.24" stroke-width="0.7"/>
    <text x="108" y="54" text-anchor="middle" font-family="Plus Jakarta Sans, sans-serif" font-size="8.5" letter-spacing="1.6" fill="${pal.accent}">${escapeXml(genreLabel.toUpperCase())}</text>
    <line x1="82" y1="68" x2="134" y2="68" stroke="${pal.accent}" stroke-opacity="0.5" stroke-width="0.9"/>
    ${titleSvg}
    <line x1="78" y1="224" x2="138" y2="224" stroke="${pal.accent}" stroke-opacity="0.45" stroke-width="0.9"/>
    <text x="108" y="246" text-anchor="middle" font-family="Plus Jakarta Sans, sans-serif" font-size="10.5" font-weight="500" fill="${pal.fg}" fill-opacity="0.92">${escapeXml(authorShort)}</text>
    ${year ? `<text x="108" y="264" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-size="9.5" fill="${pal.accent}" fill-opacity="0.85">${escapeXml(year)}</text>` : ''}
  </svg>`;
}

export function createCoverElement(book, { className = '', size = 'md' } = {}) {
  const wrap = document.createElement('div');
  wrap.className = `book-cover book-cover--${size} ${className}`.trim();

  if (book.coverUrl && /^https:\/\//i.test(book.coverUrl)) {
    const img = document.createElement('img');
    img.src = book.coverUrl;
    img.alt = getDisplayTitle(book);
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.className = 'book-cover-img';

    const swapToCloth = () => {
      wrap.innerHTML = createClothCoverSVG(book);
    };

    img.addEventListener('error', swapToCloth, { once: true });
    img.addEventListener(
      'load',
      () => {
        if (img.naturalWidth <= 2 || img.naturalHeight <= 2) swapToCloth();
      },
      { once: true }
    );
    wrap.appendChild(img);
  } else {
    wrap.innerHTML = createClothCoverSVG(book);
  }

  return wrap;
}
