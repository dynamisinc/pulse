/**
 * assets/avatar-library/generate.mjs
 * ---------------------------------------------------------------------------
 * WARNING - src/Pulse.WebApi/AvatarLibrary/{type}/ is ALSO the operator DROP-IN folder (licensed
 * photos, docs/OPERATE.md). This script therefore owns ONLY the files it generated: it records
 * them in `AvatarLibrary/{type}/.generated.json`, deletes only files listed there (when their
 * spec is gone), and MERGES its labels into `library.json`, never touching entries for files it
 * did not generate. Never rely on it to clear the folder, and never hand-edit `.generated.json`.
 * (The SVG and mock-media folders are wholly generator-owned and are rebuilt each run.)
 *
 * Deterministic, parametric generator for Pulse's BUNDLED AVATAR LIBRARY
 * (persona-management story 05, #57; COR-024).
 *
 *   npm --prefix src/frontend run avatars:render
 *
 * Same input, same output: no randomness, no clock. Everything is drawn from the spec tables below
 * (skin tone, hair style/colour, clothing, accessories, background for people; an emblem recipe for
 * organisations). To add or change an avatar edit a table and re-run. To use a licensed photo set
 * instead, do NOT touch this file: drop the photos into `src/Pulse.WebApi/AvatarLibrary/{type}/`
 * (see docs/OPERATE.md).
 *
 * Outputs (overwritten each run; see the warning above for the server folder):
 *   assets/avatar-library/svg/{type}/{slug}.svg                  the SVG sources (committed)
 *   src/frontend/public/mock-media/avatar-library/{type}/{slug}.svg   copies the mock-data mode serves
 *   src/frontend/public/mock-media/avatar-library/{type}/library.json  labels for the mock
 *   src/Pulse.WebApi/AvatarLibrary/{type}/{slug}.png             512x512 renders the server serves
 *   src/Pulse.WebApi/AvatarLibrary/{type}/library.json           [{ file, label }] labels (merged)
 *   src/Pulse.WebApi/AvatarLibrary/{type}/.generated.json        the generator's own file manifest
 *   src/frontend/src/features/controller/avatarLibrary/avatarLibraryManifest.generated.ts
 *                                                                the mock catalogue (kept in sync here)
 *
 * Why PNG: the server's media sniffer refuses SVG (an SVG can carry script), so the library ships
 * as PNG rendered here with the Playwright Chromium already in the dev toolchain. The SVGs contain
 * no script, no foreignObject and no external reference, and the mock loads them only as <img>.
 *
 * The art is original and generic: people are stylised head-and-shoulders portraits; organisations
 * get abstract emblem-analogs (shield, waves, sun, hexagons). No real agency name, seal, logo or
 * trademark is imitated, and there is no text in any image.
 */

import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const SVG_DIR = join(HERE, 'svg')
const MOCK_DIR = join(ROOT, 'src', 'frontend', 'public', 'mock-media', 'avatar-library')
const PNG_DIR = join(ROOT, 'src', 'Pulse.WebApi', 'AvatarLibrary')
const MANIFEST = join(
  ROOT, 'src', 'frontend', 'src', 'features', 'controller', 'avatarLibrary',
  'avatarLibraryManifest.generated.ts',
)

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------

const hex = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16))
const toHex = channels => `#${channels.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`
/** Mixes `a` towards `b` by `t` (0..1). */
const mix = (a, b, t) => toHex(hex(a).map((c, i) => c + (hex(b)[i] - c) * t))
const darken = (c, t) => mix(c, '#000000', t)
const lighten = (c, t) => mix(c, '#ffffff', t)

const SKIN = {
  porcelain: '#f6d9c4',
  light: '#efc4a0',
  tan: '#d9a074',
  olive: '#c08a5c',
  brown: '#9a6a43',
  deep: '#6f4429',
  ebony: '#4a2c1e',
}

const HAIR = {
  black: '#1e1a1a', darkBrown: '#3a261b', brown: '#5c3a24', auburn: '#8a3f21', blonde: '#d6b36a',
  ginger: '#b4532a', grey: '#a9a7a8', silver: '#d3d2d4', white: '#ecebea', plum: '#5b2a4f',
}

// ---------------------------------------------------------------------------
// People: head-and-shoulders portraits
// ---------------------------------------------------------------------------

const CX = 256
const HEAD_Y = 228

function hairBack(style, color) {
  const c = color
  switch (style) {
    case 'short':
      return `<ellipse cx="256" cy="205" rx="86" ry="80" fill="${c}"/>`
    case 'long':
      return `<path d="M168 222 C150 110 362 110 344 222 L356 352 Q256 384 156 352 Z" fill="${c}"/>`
    case 'bob':
      return `<path d="M170 222 C152 112 360 112 342 222 L346 312 Q256 340 166 312 Z" fill="${c}"/>`
    case 'curly': {
      const dots = []
      for (let i = 0; i <= 10; i += 1) {
        const a = Math.PI * (1.05 + (i / 10) * 0.9)
        dots.push(`<circle cx="${(256 + 92 * Math.cos(a)).toFixed(1)}" cy="${(222 + 98 * Math.sin(a)).toFixed(1)}" r="34" fill="${c}"/>`)
      }
      dots.push(`<circle cx="176" cy="262" r="26" fill="${c}"/><circle cx="336" cy="262" r="26" fill="${c}"/>`)
      return dots.join('')
    }
    case 'afro':
      return `<circle cx="256" cy="206" r="112" fill="${c}"/>`
    case 'bun':
      return `<circle cx="256" cy="112" r="36" fill="${c}"/><ellipse cx="256" cy="205" rx="84" ry="78" fill="${c}"/>`
    case 'braids':
      return [
        `<ellipse cx="256" cy="205" rx="84" ry="78" fill="${c}"/>`,
        `<path d="M176 240 L158 372 L186 372 L196 262 Z" fill="${c}"/>`,
        `<path d="M336 240 L354 372 L326 372 L316 262 Z" fill="${c}"/>`,
      ].join('')
    default: // buzz, bald
      return ''
  }
}

function hairFront(style, color) {
  const c = color
  switch (style) {
    case 'short':
    case 'bun':
      return `<path d="M180 214 Q196 148 256 146 Q316 148 332 214 Q304 176 256 178 Q208 176 180 214 Z" fill="${c}"/>`
    case 'buzz':
      return `<path d="M184 204 Q198 146 256 144 Q314 146 328 204 Q304 164 256 164 Q208 164 184 204 Z" fill="${c}" opacity="0.92"/>`
    case 'long':
    case 'braids':
      return `<path d="M178 226 Q190 144 256 142 Q326 146 334 226 Q316 178 262 172 Q206 182 178 226 Z" fill="${c}"/>`
    case 'bob':
      return `<path d="M176 232 Q188 146 256 144 Q328 148 336 232 Q312 190 262 184 Q204 192 176 232 Z" fill="${c}"/>`
    case 'curly':
      return [210, 240, 272, 302].map(x => `<circle cx="${x}" cy="${168 + (x % 3) * 4}" r="22" fill="${c}"/>`).join('')
    case 'afro':
      return `<path d="M178 206 Q198 142 256 140 Q314 142 334 206 Q300 160 256 160 Q212 160 178 206 Z" fill="${c}"/>`
    default:
      return ''
  }
}

function neckline(kind, skin, top) {
  const shade = darken(skin, 0.12)
  switch (kind) {
    case 'v':
      return `<path d="M214 372 L256 436 L298 372 Z" fill="${shade}"/>`
    case 'hoodie':
      return [
        `<path d="M196 372 Q256 450 316 372 L338 392 Q256 476 174 392 Z" fill="${darken(top, 0.18)}"/>`,
        `<path d="M222 372 Q256 420 290 372 Z" fill="${shade}"/>`,
      ].join('')
    case 'collar':
      return [
        `<path d="M216 372 Q256 410 296 372 L296 380 Q256 420 216 380 Z" fill="${shade}"/>`,
        `<path d="M206 366 L250 420 L226 440 L180 392 Z" fill="${lighten(top, 0.25)}"/>`,
        `<path d="M306 366 L262 420 L286 440 L332 392 Z" fill="${lighten(top, 0.25)}"/>`,
      ].join('')
    default: // crew
      return `<path d="M216 372 Q256 424 296 372 Z" fill="${shade}"/>`
  }
}

function accessories(list, spec) {
  const out = []
  const frame = '#26211f'
  if (list.includes('glasses')) {
    out.push(
      `<g fill="rgba(255,255,255,0.14)" stroke="${frame}" stroke-width="6">`
      + '<circle cx="222" cy="232" r="27"/><circle cx="290" cy="232" r="27"/></g>'
      + `<path d="M249 230 Q256 224 263 230" fill="none" stroke="${frame}" stroke-width="6"/>`
      + `<path d="M195 228 L176 222 M317 228 L336 222" stroke="${frame}" stroke-width="5"/>`,
    )
  }
  if (list.includes('sunglasses')) {
    out.push(
      `<g fill="${frame}"><rect x="188" y="214" width="64" height="40" rx="16"/><rect x="260" y="214" width="64" height="40" rx="16"/></g>`
      + `<path d="M250 226 L262 226" stroke="${frame}" stroke-width="6"/>`
      + '<path d="M198 224 L222 222" stroke="rgba(255,255,255,0.35)" stroke-width="5" stroke-linecap="round"/>'
      + '<path d="M270 224 L294 222" stroke="rgba(255,255,255,0.35)" stroke-width="5" stroke-linecap="round"/>',
    )
  }
  if (list.includes('cap')) {
    const cap = spec.capColor ?? '#2f4a6e'
    out.push(
      `<path d="M174 196 C174 118 338 118 338 196 Z" fill="${cap}"/>`
      + `<path d="M170 192 L352 192 Q376 194 374 208 L172 206 Z" fill="${darken(cap, 0.22)}"/>`
      + `<circle cx="256" cy="136" r="7" fill="${darken(cap, 0.22)}"/>`,
    )
  }
  if (list.includes('earrings')) {
    out.push('<circle cx="176" cy="266" r="6" fill="#e6c25a"/><circle cx="336" cy="266" r="6" fill="#e6c25a"/>')
  }
  return out.join('')
}

function beard(style, color) {
  if (style === 'full') {
    return `<path d="M178 238 C174 336 338 336 334 238 C322 276 302 290 256 290 C210 290 190 276 178 238 Z" fill="${color}"/>`
  }
  if (style === 'stubble') {
    return `<path d="M180 244 C180 330 332 330 332 244 C320 280 298 292 256 292 C214 292 192 280 180 244 Z" fill="${color}" opacity="0.38"/>`
  }
  if (style === 'goatee') {
    return `<path d="M232 276 Q256 270 280 276 Q282 318 256 326 Q230 318 232 276 Z" fill="${color}"/>`
  }
  return ''
}

/**
 * A hijab-style headscarf: covers the hairline, ears and sides of the face, wraps under the chin and
 * drapes over the neck and shoulders, with a face opening (even-odd hole) and subtle fold lines.
 */
function hijab(color) {
  const fold = darken(color, 0.22)
  return [
    `<path fill-rule="evenodd" fill="${color}" d="M256 110 C342 110 368 180 364 252 C362 312 384 352 428 384 L450 450 L62 450 L84 384 C128 352 150 312 148 252 C144 180 170 110 256 110 Z M256 158 C302 158 328 198 328 240 C328 284 304 320 256 324 C208 320 184 284 184 240 C184 198 210 158 256 158 Z"/>`,
    `<path d="M190 236 C190 300 168 346 118 396 M322 236 C322 300 344 346 394 396 M204 334 Q256 366 308 334" fill="none" stroke="${fold}" stroke-width="5" stroke-linecap="round" opacity="0.7"/>`,
    `<path d="M256 118 C300 120 330 150 336 200" fill="none" stroke="${lighten(color, 0.18)}" stroke-width="5" stroke-linecap="round" opacity="0.6"/>`,
  ].join('')
}

/** One head-and-shoulders portrait as an SVG string. */
function portrait(spec) {
  const skin = SKIN[spec.skin]
  const skinShade = darken(skin, 0.14)
  const hair = HAIR[spec.hairColor] ?? HAIR.black
  const id = spec.slug.replace(/[^a-z0-9]/g, '')
  const acc = spec.accessories ?? []
  const scarf = acc.includes('headscarf')
  const scarfColor = spec.scarfColor ?? '#7d3b5b'
  const bgDark = darken(spec.bg, 0.22)
  const bgLight = lighten(spec.bg, 0.2)
  const bare = scarf || spec.hairStyle === 'bald'
  const brow = bare ? darken(skin, 0.55) : hair
  const mouth = spec.mouth === 'grin'
    ? '<path d="M228 272 Q256 302 284 272 Q256 282 228 272 Z" fill="#fff" stroke="#8c3f3a" stroke-width="3" stroke-linejoin="round"/>'
    : spec.mouth === 'neutral'
      ? '<path d="M236 278 Q256 284 276 278" fill="none" stroke="#8c3f3a" stroke-width="5" stroke-linecap="round"/>'
      : '<path d="M232 274 Q256 296 280 274" fill="none" stroke="#8c3f3a" stroke-width="5" stroke-linecap="round"/>'
  const hasBeard = spec.beard !== undefined && spec.beard !== 'none'
  const mouthOnBeard = spec.beard === 'full' ? mouth.replace(/#8c3f3a/g, '#e9a79c') : mouth

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${spec.label}">`,
    `<defs><linearGradient id="bg-${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bgLight}"/><stop offset="1" stop-color="${bgDark}"/></linearGradient></defs>`,
    `<rect width="512" height="512" fill="url(#bg-${id})"/>`,
    `<circle cx="256" cy="250" r="190" fill="${lighten(spec.bg, 0.32)}" opacity="0.35"/>`,
    scarf ? '' : hairBack(spec.hairStyle, hair),
    // Body: shoulders, then neck, then neckline.
    `<path d="M30 512 C30 418 130 372 256 372 C382 372 482 418 482 512 Z" fill="${spec.top}"/>`,
    `<path d="M150 512 C158 462 190 430 214 408 M362 512 C354 462 322 430 298 408" fill="none" stroke="${darken(spec.top, 0.14)}" stroke-width="6" stroke-linecap="round"/>`,
    `<rect x="224" y="296" width="64" height="86" rx="22" fill="${skinShade}"/>`,
    neckline(spec.neckline ?? 'crew', skin, spec.top),
    // Head
    scarf ? '' : `<ellipse cx="177" cy="240" rx="14" ry="23" fill="${skinShade}"/><ellipse cx="335" cy="240" rx="14" ry="23" fill="${skinShade}"/>`,
    `<ellipse cx="${CX}" cy="${HEAD_Y}" rx="78" ry="94" fill="${skin}"/>`,
    scarf ? hijab(scarfColor) : hairFront(spec.hairStyle, hair),
    hasBeard ? beard(spec.beard, hair) : '',
    // Face
    '<circle cx="204" cy="262" r="18" fill="#e0707a" opacity="0.14"/><circle cx="308" cy="262" r="18" fill="#e0707a" opacity="0.14"/>',
    `<path d="M196 206 Q222 192 246 204 M266 204 Q290 192 316 206" fill="none" stroke="${brow}" stroke-width="7" stroke-linecap="round"/>`,
    '<ellipse cx="222" cy="228" rx="8" ry="10" fill="#2a1d17"/><ellipse cx="290" cy="228" rx="8" ry="10" fill="#2a1d17"/>',
    '<circle cx="225" cy="225" r="2.6" fill="#fff"/><circle cx="293" cy="225" r="2.6" fill="#fff"/>',
    `<path d="M256 238 Q248 266 262 268" fill="none" stroke="${darken(skin, 0.3)}" stroke-width="4" stroke-linecap="round" opacity="0.7"/>`,
    mouthOnBeard,
    accessories(acc, spec),
    '</svg>',
  ].join('\n')
}

const PEOPLE = {
  citizen: [
    { slug: 'citizen-curly-teal', label: 'Curly hair, teal top', skin: 'brown', hairStyle: 'curly', hairColor: 'black', top: '#2a8c8c', bg: '#f1d9a8', mouth: 'smile' },
    { slug: 'citizen-short-grey-glasses', label: 'Short grey hair, glasses, green sweater', skin: 'porcelain', hairStyle: 'short', hairColor: 'grey', top: '#5b7f4f', bg: '#bcd3e6', accessories: ['glasses'], neckline: 'collar', mouth: 'smile' },
    { slug: 'citizen-long-auburn-denim', label: 'Long auburn hair, denim jacket', skin: 'light', hairStyle: 'long', hairColor: 'auburn', top: '#4a6a99', bg: '#e8c9c1', neckline: 'v', mouth: 'grin' },
    { slug: 'citizen-headscarf-plum', label: 'Plum headscarf, cream top', skin: 'olive', hairStyle: 'bald', hairColor: 'black', top: '#efe4cf', bg: '#c9d9c4', accessories: ['headscarf'], scarfColor: '#7d3b5b', mouth: 'smile' },
    { slug: 'citizen-beard-cap-navy', label: 'Beard, navy cap, grey hoodie', skin: 'tan', hairStyle: 'short', hairColor: 'darkBrown', top: '#7a828c', bg: '#d8cbb4', accessories: ['cap'], capColor: '#2f4a6e', beard: 'full', neckline: 'hoodie', mouth: 'smile' },
    { slug: 'citizen-afro-yellow', label: 'Afro, yellow top', skin: 'ebony', hairStyle: 'afro', hairColor: 'black', top: '#d9a82a', bg: '#b9c6e0', accessories: ['earrings'], mouth: 'grin' },
    { slug: 'citizen-bun-blonde-red', label: 'Blonde bun, red top', skin: 'light', hairStyle: 'bun', hairColor: 'blonde', top: '#b8433e', bg: '#cfe0d6', mouth: 'smile' },
    { slug: 'citizen-buzz-stubble-blue', label: 'Buzz cut, stubble, blue shirt', skin: 'deep', hairStyle: 'buzz', hairColor: 'black', top: '#3d6fa8', bg: '#ead7b9', beard: 'stubble', neckline: 'collar', mouth: 'neutral' },
  ],
  influencer: [
    { slug: 'influencer-sunglasses-coral', label: 'Sunglasses, coral top, peach background', skin: 'tan', hairStyle: 'long', hairColor: 'darkBrown', top: '#e9604f', bg: '#ffc9a8', accessories: ['sunglasses', 'earrings'], neckline: 'v', mouth: 'grin' },
    { slug: 'influencer-curly-violet', label: 'Curly hair, violet top, lilac background', skin: 'deep', hairStyle: 'curly', hairColor: 'plum', top: '#7a49c4', bg: '#d9c3f2', accessories: ['earrings'], mouth: 'grin' },
    { slug: 'influencer-beard-cap-orange', label: 'Beard, orange cap, mustard top', skin: 'olive', hairStyle: 'short', hairColor: 'black', top: '#d99a2b', bg: '#8fd0c4', accessories: ['cap'], capColor: '#e0662c', beard: 'full', mouth: 'grin' },
    { slug: 'influencer-bob-ginger-green', label: 'Ginger bob, glasses, green jacket', skin: 'porcelain', hairStyle: 'bob', hairColor: 'ginger', top: '#2f9a6b', bg: '#ffe29a', accessories: ['glasses'], neckline: 'collar', mouth: 'smile' },
    { slug: 'influencer-braids-pink', label: 'Braids, pink top, sky background', skin: 'ebony', hairStyle: 'braids', hairColor: 'black', top: '#e45c93', bg: '#9fd3f2', mouth: 'grin' },
    { slug: 'influencer-buzz-goatee-black', label: 'Buzz cut, goatee, black tee, gold background', skin: 'brown', hairStyle: 'buzz', hairColor: 'black', top: '#2b2b30', bg: '#e8b84a', beard: 'goatee', mouth: 'smile' },
  ],
  'bad-actor': [
    { slug: 'bad-actor-short-brown-grey', label: 'Short brown hair, grey sweater', skin: 'light', hairStyle: 'short', hairColor: 'brown', top: '#80858c', bg: '#cfd5da', neckline: 'crew', mouth: 'neutral' },
    { slug: 'bad-actor-beard-hoodie-green', label: 'Beard, green hoodie', skin: 'tan', hairStyle: 'short', hairColor: 'darkBrown', top: '#4f6b4a', bg: '#d4cfc4', beard: 'full', neckline: 'hoodie', mouth: 'smile' },
    { slug: 'bad-actor-bob-glasses-navy', label: 'Bob haircut, glasses, navy top', skin: 'porcelain', hairStyle: 'bob', hairColor: 'blonde', top: '#33476b', bg: '#e1d6cc', accessories: ['glasses'], neckline: 'v', mouth: 'smile' },
    { slug: 'bad-actor-cap-stubble-red', label: 'Red cap, stubble, work shirt', skin: 'olive', hairStyle: 'short', hairColor: 'black', top: '#9c5a3a', bg: '#c9d6cf', accessories: ['cap'], capColor: '#a83c36', beard: 'stubble', neckline: 'collar', mouth: 'neutral' },
    { slug: 'bad-actor-long-black-denim', label: 'Long dark hair, denim shirt', skin: 'brown', hairStyle: 'long', hairColor: 'black', top: '#5c7799', bg: '#dccbc2', neckline: 'collar', mouth: 'smile' },
    { slug: 'bad-actor-bun-grey-teal', label: 'Grey bun, glasses, teal cardigan', skin: 'light', hairStyle: 'bun', hairColor: 'silver', top: '#3f7f80', bg: '#e6dfd0', accessories: ['glasses'], neckline: 'v', mouth: 'smile' },
  ],
}

// ---------------------------------------------------------------------------
// Organisations: emblem-analog marks
// ---------------------------------------------------------------------------

const round = n => Number(n.toFixed(1))
const polygon = (points, attrs) => `<polygon points="${points.map(p => p.map(round).join(',')).join(' ')}" ${attrs}/>`

function starPoints(cx, cy, outer, inner, tips = 5) {
  const pts = []
  for (let i = 0; i < tips * 2; i += 1) {
    const radius = i % 2 === 0 ? outer : inner
    const angle = -Math.PI / 2 + (i * Math.PI) / tips
    pts.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)])
  }
  return pts
}

function hexPoints(cx, cy, r, rotate = 0) {
  return Array.from({ length: 6 }, (_, i) => {
    const a = rotate + (Math.PI / 3) * i
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })
}

function cloud(cx, cy, s, fill) {
  return `<g fill="${fill}"><circle cx="${round(cx - 54 * s)}" cy="${round(cy + 6 * s)}" r="${round(40 * s)}"/><circle cx="${cx}" cy="${round(cy - 18 * s)}" r="${round(58 * s)}"/><circle cx="${round(cx + 62 * s)}" cy="${round(cy + 8 * s)}" r="${round(44 * s)}"/><rect x="${round(cx - 94 * s)}" y="${round(cy + 6 * s)}" width="${round(192 * s)}" height="${round(44 * s)}" rx="${round(22 * s)}"/></g>`
}

function spiral(cx, cy, turns, maxR) {
  const pts = []
  const steps = 160
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    const a = t * turns * Math.PI * 2
    const r = 14 + t * maxR
    pts.push(`${round(cx + r * Math.cos(a))},${round(cy + r * Math.sin(a))}`)
  }
  return `<polyline points="${pts.join(' ')}" fill="none" stroke="#fff" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>`
}

const SHIELD = 'M256 92 L394 138 L394 262 C394 344 334 396 256 428 C178 396 118 344 118 262 L118 138 Z'

const EMBLEMS = {
  agency: [
    { slug: 'agency-shield-cross-navy', label: 'Shield with cross, navy', bg: '#1f3a5f',
      art: () => `<path d="${SHIELD}" fill="#f4f1ea"/><path d="M226 170 h60 v50 h50 v60 h-50 v50 h-60 v-50 h-50 v-60 h50 Z" fill="#1f3a5f"/>` },
    { slug: 'agency-shield-star-crimson', label: 'Shield with star, crimson', bg: '#8f2a2e',
      art: () => `<path d="${SHIELD}" fill="#f6efe3"/>${polygon(starPoints(256, 262, 98, 40), 'fill="#8f2a2e"')}` },
    { slug: 'agency-ring-chevrons-green', label: 'Ring with chevrons, green', bg: '#2d5a45',
      art: () => '<circle cx="256" cy="256" r="146" fill="none" stroke="#f4f1ea" stroke-width="20"/>'
        + [0, 1, 2].map(i => `<polyline points="186,${232 + i * 40} 256,${192 + i * 40} 326,${232 + i * 40}" fill="none" stroke="#f4f1ea" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>`).join('') },
    { slug: 'agency-columns-slate', label: 'Civic building with columns, slate', bg: '#3d4a5c',
      art: () => '<polygon points="256,110 410,194 102,194" fill="#f1ede4"/><rect x="108" y="388" width="296" height="26" rx="4" fill="#f1ede4"/>'
        + [136, 206, 276, 346].map(x => `<rect x="${x}" y="208" width="30" height="168" rx="6" fill="#f1ede4"/>`).join('') },
    { slug: 'agency-hexagon-compass-amber', label: 'Hexagon with compass diamond, amber', bg: '#b4651d',
      art: () => `${polygon(hexPoints(256, 256, 150, Math.PI / 6), 'fill="none" stroke="#fbf3e2" stroke-width="20" stroke-linejoin="round"')}${polygon([[256, 150], [300, 256], [256, 362], [212, 256]], 'fill="#fbf3e2"')}${polygon([[150, 256], [256, 212], [362, 256], [256, 300]], 'fill="#fbf3e2" opacity="0.55"')}` },
  ],
  'news-outlet': [
    { slug: 'news-outlet-broadcast-waves-indigo', label: 'Broadcast waves, indigo', bg: '#2e3a87',
      art: () => '<circle cx="256" cy="256" r="26" fill="#fff"/>'
        + [70, 120, 170].map(r => `<path d="M${round(256 - r * 0.7)} ${round(256 - r * 0.7)} A${r} ${r} 0 0 0 ${round(256 - r * 0.7)} ${round(256 + r * 0.7)} M${round(256 + r * 0.7)} ${round(256 - r * 0.7)} A${r} ${r} 0 0 1 ${round(256 + r * 0.7)} ${round(256 + r * 0.7)}" fill="none" stroke="#fff" stroke-width="20" stroke-linecap="round"/>`).join('') },
    { slug: 'news-outlet-globe-grid-teal', label: 'Globe grid, teal', bg: '#1d6f73',
      art: () => '<circle cx="256" cy="256" r="150" fill="none" stroke="#f3fbfa" stroke-width="18"/><ellipse cx="256" cy="256" rx="64" ry="150" fill="none" stroke="#f3fbfa" stroke-width="16"/><path d="M106 256 H406 M130 176 H382 M130 336 H382" stroke="#f3fbfa" stroke-width="16" stroke-linecap="round"/>' },
    { slug: 'news-outlet-columns-page-charcoal', label: 'Page with columns, charcoal', bg: '#34383f',
      art: () => '<rect x="122" y="112" width="268" height="288" rx="18" fill="#f1eee6"/><rect x="152" y="144" width="208" height="46" rx="8" fill="#34383f"/>'
        + '<rect x="152" y="212" width="60" height="150" rx="8" fill="#9aa0aa"/><rect x="226" y="212" width="60" height="150" rx="8" fill="#9aa0aa"/><rect x="300" y="212" width="60" height="150" rx="8" fill="#9aa0aa"/>' },
    { slug: 'news-outlet-bolt-crimson', label: 'Lightning bolt, crimson', bg: '#9b2431',
      art: () => polygon([[292, 104], [168, 276], [240, 276], [214, 408], [348, 224], [272, 224]], 'fill="#fff6e8" stroke="#fff6e8" stroke-width="10" stroke-linejoin="round"') },
    { slug: 'news-outlet-play-circle-blue', label: 'Play triangle in circle, blue', bg: '#1f5fa6',
      art: () => `<circle cx="256" cy="256" r="148" fill="none" stroke="#f2f7fd" stroke-width="20"/>${polygon([[222, 190], [222, 322], [330, 256]], 'fill="#f2f7fd" stroke="#f2f7fd" stroke-width="12" stroke-linejoin="round"')}` },
  ],
  'weather-scientific': [
    { slug: 'weather-scientific-sun-rays-amber', label: 'Sun with rays, amber', bg: '#d4811f',
      art: () => '<circle cx="256" cy="256" r="74" fill="#fff4cf"/>'
        + Array.from({ length: 8 }, (_, i) => {
          const a = (Math.PI / 4) * i
          return `<line x1="${round(256 + 112 * Math.cos(a))}" y1="${round(256 + 112 * Math.sin(a))}" x2="${round(256 + 164 * Math.cos(a))}" y2="${round(256 + 164 * Math.sin(a))}" stroke="#fff4cf" stroke-width="22" stroke-linecap="round"/>`
        }).join('') },
    { slug: 'weather-scientific-cloud-sky-blue', label: 'Cloud, sky blue', bg: '#3b82c4',
      art: () => cloud(256, 256, 1.35, '#f5faff') },
    { slug: 'weather-scientific-cloud-rain-slate', label: 'Cloud with rain, slate', bg: '#46586b',
      art: () => cloud(256, 214, 1.2, '#eef3f8')
        + [176, 256, 336].map(x => `<line x1="${x}" y1="330" x2="${x - 22}" y2="392" stroke="#9fd0f4" stroke-width="20" stroke-linecap="round"/>`).join('') },
    { slug: 'weather-scientific-swirl-storm-deep', label: 'Storm swirl, deep blue', bg: '#17365d',
      art: () => `${spiral(256, 256, 2.4, 150)}<circle cx="256" cy="256" r="12" fill="#fff"/>` },
  ],
  business: [
    { slug: 'business-hex-stack-teal', label: 'Stacked hexagons, teal', bg: '#1f7a76',
      art: () => [[256, 180], [190, 292], [322, 292]].map(([x, y], i) => polygon(hexPoints(x, y, 64, Math.PI / 6), `fill="${['#f2fbfa', '#cdeceb', '#a3dcd9'][i]}"`)).join('') },
    { slug: 'business-bars-rising-green', label: 'Rising bars, green', bg: '#2f6b3a',
      art: () => [0, 1, 2, 3].map(i => `<rect x="${130 + i * 66}" y="${360 - (i + 1) * 54}" width="46" height="${(i + 1) * 54 + 6}" rx="8" fill="#f1f7ee"/>`).join('') },
    { slug: 'business-leaf-circle-forest', label: 'Leaf in circle, forest green', bg: '#25513b',
      art: () => '<circle cx="256" cy="256" r="150" fill="none" stroke="#eef6ec" stroke-width="18"/><path d="M256 134 C356 190 356 322 256 378 C156 322 156 190 256 134 Z" fill="#eef6ec"/><path d="M256 168 V352" stroke="#25513b" stroke-width="12" stroke-linecap="round"/>' },
    { slug: 'business-diamond-quad-plum', label: 'Four diamonds, plum', bg: '#5a2d5c',
      art: () => [[256, 160], [160, 256], [352, 256], [256, 352]].map(([x, y], i) => polygon([[x, y - 66], [x + 66, y], [x, y + 66], [x - 66, y]], `fill="${['#f7ecf6', '#e5cbe3', '#e5cbe3', '#f7ecf6'][i]}"`)).join('') },
    { slug: 'business-ring-dot-gold', label: 'Ring with dot, gold', bg: '#8a6a14',
      art: () => '<circle cx="256" cy="256" r="150" fill="none" stroke="#fdf4d6" stroke-width="22"/><circle cx="256" cy="256" r="84" fill="none" stroke="#fdf4d6" stroke-width="14" opacity="0.7"/><circle cx="318" cy="200" r="30" fill="#fdf4d6"/>' },
  ],
}

function emblem(spec) {
  const id = spec.slug.replace(/[^a-z0-9]/g, '')
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${spec.label}">`,
    `<defs><linearGradient id="bg-${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${lighten(spec.bg, 0.14)}"/><stop offset="1" stop-color="${darken(spec.bg, 0.2)}"/></linearGradient></defs>`,
    `<rect width="512" height="512" fill="url(#bg-${id})"/>`,
    spec.art(),
    '</svg>',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Catalogue + output
// ---------------------------------------------------------------------------

const LIBRARY = []
for (const [personaType, specs] of Object.entries(PEOPLE)) {
  for (const spec of specs) LIBRARY.push({ personaType, kind: 'portrait', slug: spec.slug, label: spec.label, svg: portrait(spec) })
}
for (const [personaType, specs] of Object.entries(EMBLEMS)) {
  for (const spec of specs) LIBRARY.push({ personaType, kind: 'mark', slug: spec.slug, label: spec.label, svg: emblem(spec) })
}

function assertSafe(item) {
  if (!/^[a-z0-9-]{1,64}$/.test(item.slug)) throw new Error(`bad slug ${item.slug}`)
  if (/<script|foreignObject|href=|xlink:|@import|url\((?!#)/i.test(item.svg)) {
    throw new Error(`unsafe svg ${item.slug}`)
  }
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

const GENERATED_MANIFEST = '.generated.json'

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

const types = [...new Set(LIBRARY.map(item => item.personaType))]
for (const type of types) {
  // Start clean so a removed avatar does not linger. SVG + mock folders are wholly ours; the
  // server folder is shared with the drop-in, so only previously GENERATED files are removed.
  for (const base of [SVG_DIR, MOCK_DIR]) rmSync(join(base, type), { recursive: true, force: true })
  const ours = new Set(LIBRARY.filter(item => item.personaType === type).map(item => `${item.slug}.png`))
  const previous = readJson(join(PNG_DIR, type, GENERATED_MANIFEST), [])
  for (const file of Array.isArray(previous) ? previous : []) {
    // Only a bare file name this generator could have written; never a path out of the folder.
    if (typeof file !== 'string' || basename(file) !== file || !file.endsWith('.png')) continue
    if (!ours.has(file)) rmSync(join(PNG_DIR, type, file), { force: true })
  }
}

const require = createRequire(join(ROOT, 'src', 'frontend', 'package.json'))
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 })
  let pngBytes = 0
  for (const item of LIBRARY) {
    assertSafe(item)
    write(join(SVG_DIR, item.personaType, `${item.slug}.svg`), `${item.svg}\n`)
    write(join(MOCK_DIR, item.personaType, `${item.slug}.svg`), `${item.svg}\n`)
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${item.svg}</body></html>`)
    const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 512, height: 512 }, omitBackground: false })
    write(join(PNG_DIR, item.personaType, `${item.slug}.png`), png)
    pngBytes += statSync(join(PNG_DIR, item.personaType, `${item.slug}.png`)).size
  }
  for (const type of types) {
    const mine = LIBRARY.filter(item => item.personaType === type)
    const generated = mine.map(item => ({ file: `${item.slug}.png`, label: item.label }))
    // MERGE: keep entries for files this script did not generate (drop-in photos), after ours.
    const known = new Set([
      ...generated.map(entry => entry.file),
      ...readJson(join(PNG_DIR, type, GENERATED_MANIFEST), []),
    ])
    const existing = readJson(join(PNG_DIR, type, 'library.json'), [])
    const foreign = Array.isArray(existing)
      ? existing.filter(entry => entry && typeof entry.file === 'string' && !known.has(entry.file))
      : []
    write(join(PNG_DIR, type, 'library.json'), `${JSON.stringify([...generated, ...foreign], null, 2)}\n`)
    write(join(PNG_DIR, type, GENERATED_MANIFEST), `${JSON.stringify(generated.map(entry => entry.file), null, 2)}\n`)
    const mockLabels = JSON.stringify(generated, null, 2)
    write(join(MOCK_DIR, type, 'library.json'), `${mockLabels.replace(/\.png"/g, '.svg"')}\n`)
  }

  const sorted = [...LIBRARY].sort((a, b) =>
    a.personaType === b.personaType ? a.label.localeCompare(b.label) : a.personaType.localeCompare(b.personaType))
  const rows = sorted.map(item => `  { id: '${item.personaType}/${item.slug}', personaType: '${item.personaType}', kind: '${item.kind}', label: '${item.label.replace(/'/g, "\\'")}', file: '${item.slug}.svg' },`)
  write(MANIFEST, [
    '/**',
    ' * features/controller/avatarLibrary/avatarLibraryManifest.generated.ts',
    ' * GENERATED by assets/avatar-library/generate.mjs (npm run avatars:render). DO NOT EDIT.',
    ' * The mock-mode avatar catalogue: one row per generated SVG in public/mock-media/avatar-library/.',
    ' * The server builds the same list by scanning AvatarLibrary/ (persona-management story 05, #57).',
    ' */',
    '',
    'export interface AvatarManifestRow {',
    '  readonly id: string',
    '  readonly personaType: string',
    "  readonly kind: 'portrait' | 'mark'",
    '  readonly label: string',
    '  readonly file: string',
    '}',
    '',
    'export const AVATAR_LIBRARY_MANIFEST: readonly AvatarManifestRow[] = [',
    ...rows,
    ']',
    '',
  ].join('\n'))

  const counts = Object.fromEntries(types.map(type => [type, LIBRARY.filter(item => item.personaType === type).length]))
  console.log(`avatars: ${LIBRARY.length} total`, counts, `png bytes: ${pngBytes}`)
} finally {
  await browser.close()
}
