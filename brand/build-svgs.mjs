// Regenerates every logo file in brand/svg from geometry.mjs.
// Run: node brand/build-svgs.mjs
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COLORS as C, SYMBOL_MARK, holes, ticket, wordmark, wordmark2 } from "./geometry.mjs";

const out = join(dirname(fileURLToPath(import.meta.url)), "svg");
mkdirSync(out, { recursive: true });

const r2 = (n) => Math.round(n * 100) / 100;
const svg = (viewBox, body, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${extra}>${body}</svg>\n`;

const wm = wordmark();
const wm2 = wordmark2();
const T = ticket(6);
const H = holes();

// Symbol, knocked out: one colour, the S and the perforation are holes.
export const symbolKnockout = (fill) => `<path fill="${fill}" fill-rule="evenodd" d="${T}${H}${SYMBOL_MARK}"/>`;
// Symbol, two colours: paper ticket, ink S.
export const symbolTwoTone = (paper, ink) =>
  `<path fill="${paper}" fill-rule="evenodd" d="${T}${H}"/><path fill="${ink}" d="${SYMBOL_MARK}"/>`;
export const wordmarkPaths = (fill) => `<path fill="${fill}" fill-rule="evenodd" d="${wm.body}"/>`;
export const wordmark2Paths = (fill) => `<path fill="${fill}" fill-rule="evenodd" d="${wm2.body}"/>`;

const SYM_VB = "22 12 76 96";
const WM_VB = `0 ${wm.top} ${r2(wm.width)} ${r2(wm.bottom - wm.top)}`;
const WM2_VB = `0 ${wm2.top} ${r2(wm2.width)} ${r2(wm2.bottom - wm2.top)}`;

// Horizontal lockup: one-line wordmark, x-height centred on the ticket.
const hs = 0.95;
const hx = 116;
const hy = 60 - 40 * hs;
const H_VB = `22 12 ${r2(hx + wm.width * hs - 22)} 96`;
const lockupH = (sym, word) => `${sym}<g transform="translate(${hx} ${r2(hy)}) scale(${hs})">${word}</g>`;

// Compact lockup: two-line wordmark beside the ticket, ascender top to ticket top, last baseline to the valley.
const cs = 88 / (60 + 62 - 4);
const cx = 112;
const cy = 12 - 4 * cs;
const C_VB = `22 12 ${r2(cx + wm2.width * cs - 22)} 96`;
const lockupC = (sym, word) => `${sym}<g transform="translate(${cx} ${r2(cy)}) scale(${r2(cs * 1000) / 1000})">${word}</g>`;

export const LAYOUT = { SYM_VB, WM_VB, WM2_VB, H_VB, C_VB };
export const lockups = { lockupH, lockupC };

// Favicon: below 48 px the ticket turns to mush, so it is just the S on a Birome tile.
const fs = 24 / 56;
export const favicon = () =>
  `<rect width="32" height="32" rx="5" fill="${C.birome}"/><path fill="${C.papel}" transform="translate(${r2(16 - 60 * fs)} ${r2(4 - 37 * fs)}) scale(${r2(fs * 1000) / 1000})" d="${SYMBOL_MARK}"/>`;
export const avatar = () =>
  `<rect width="1080" height="1080" fill="${C.birome}"/><g transform="translate(120 120) scale(7)">${symbolTwoTone(C.papel, C.birome)}</g>`;

const files = {
  "salecomanda-symbol-birome.svg": svg(SYM_VB, symbolKnockout(C.birome)),
  "salecomanda-symbol-papel.svg": svg(SYM_VB, symbolKnockout(C.papel)),
  "salecomanda-symbol-carbon.svg": svg(SYM_VB, symbolKnockout(C.carbon)),
  "salecomanda-symbol-two-tone.svg": svg(SYM_VB, symbolTwoTone(C.papel, C.birome)),
  "salecomanda-favicon.svg": svg("0 0 32 32", favicon()),
  "salecomanda-avatar-1080.svg": svg("0 0 1080 1080", avatar()),
  "salecomanda-wordmark-birome.svg": svg(WM_VB, wordmarkPaths(C.birome)),
  "salecomanda-wordmark-papel.svg": svg(WM_VB, wordmarkPaths(C.papel)),
  "salecomanda-wordmark-carbon.svg": svg(WM_VB, wordmarkPaths(C.carbon)),
  "salecomanda-lockup-horizontal.svg": svg(H_VB, lockupH(symbolKnockout(C.birome), wordmarkPaths(C.birome))),
  "salecomanda-lockup-horizontal-papel.svg": svg(H_VB, lockupH(symbolKnockout(C.papel), wordmarkPaths(C.papel))),
  "salecomanda-lockup-compact.svg": svg(C_VB, lockupC(symbolKnockout(C.birome), wordmark2Paths(C.birome))),
  "salecomanda-lockup-compact-papel.svg": svg(C_VB, lockupC(symbolKnockout(C.papel), wordmark2Paths(C.papel))),
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const old of readdirSync(out)) if (old.endsWith(".svg") && !(old in files)) unlinkSync(join(out, old));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(out, name), content);
  console.log(`wrote ${Object.keys(files).length} files to ${out}`);
}
