// API 키 없이 브라우저에서 직접 악보를 읽습니다: 음자리표·조표·박자표·음표머리·임시표 → 왼손 코드
import { contentStart } from "./detect.js";

const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const SEMITONE = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B (음이름 번호)
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];
// 낮은음자리표에서 조표가 놓이는 자리 (맨 아래 줄 = 0, 한 칸에 1)
const SHARP_STEPS = [6, 3, 7, 4, 1, 5, 2];
const FLAT_STEPS = [2, 5, 1, 4, 0, 3, -1];

const mod = (n, m) => ((n % m) + m) % m;

// ------------------------------------------------------------ 오선을 지운 흑백 영역

/**
 * 2분·온음표의 타원형 구멍을 메운다. 오선에 걸려 둘로 나뉜 구멍도 각각 메워짐.
 * 올림표·제자리표(양쪽 획이 위아래로 뻗음), 좁은 내림표 구멍, 네모난 칸은 제외.
 */
function fillHoles(ink, w, h, sp, y0, suspects) {
  const seen = new Uint8Array(w * h);
  const get = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? ink[y * w + x] : 0);
  const long = (x, y, dir) => {
    for (let d = Math.round(sp * 0.5); d <= sp * 1.4; d++) if (!get(x, y + dir * d)) return false;
    return true;
  };
  const fill = [];
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] || seen[start]) continue;
    const pixels = [start];
    seen[start] = 1;
    let minX = w, maxX = 0, minY = h, maxY = 0, open = false;
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k], px = p % w, py = (p / w) | 0;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      if (px === 0 || py === 0 || px === w - 1 || py === h - 1) open = true;
      for (const n of [p - 1, p + 1, p - w, p + w]) {
        if (n < 0 || n >= ink.length || seen[n] || ink[n]) continue;
        seen[n] = 1;
        pixels.push(n);
      }
    }
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    if (open || cw < sp * 0.45 || cw > sp * 1.25 || ch < sp * 0.15 || ch > sp * 0.9) continue;
    if (pixels.length > cw * ch * 0.86) continue; // 네모난 칸
    const cy = (minY + maxY) >> 1;
    const side = (from, to, dir) => {
      for (let x = from; x <= to; x++) if (long(x, cy, dir)) return true;
      return false;
    };
    const near = Math.round(sp * 0.25);
    const leftUp = side(minX - near, minX - 1, -1), leftDown = side(minX - near, minX - 1, 1);
    const rightUp = side(maxX + 1, maxX + near, -1), rightDown = side(maxX + 1, maxX + near, 1);
    // 올림표·제자리표처럼 보이면 일단 메우되 기록: 맞닿아 쌓인 2분·온음표 화음과 구별은 나중에
    if ((leftUp && rightDown) || (rightUp && leftDown)) suspects.push({ x0: minX, x1: maxX, y: cy + y0 });
    fill.push(...pixels);
  }
  for (const p of fill) ink[p] = 1;
}

/**
 * 아르페지오 물결 기호(세로로 긴 굵은 물결)를 지운다.
 * 기둥은 가늘고, 음표머리는 한 곳만 굵고, 임시표는 획이 가늘어서 구별된다.
 */
function removeWavyLines(ink, w, h, sp) {
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    const pixels = [start];
    seen[start] = 1;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k], px = p % w, py = (p / w) | 0;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy, n = ny * w + nx;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[n] || !ink[n]) continue;
          seen[n] = 1;
          pixels.push(n);
        }
      }
    }
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    if (ch < sp * 2.5 || ch > sp * 7 || cw > sp * 1.15 || cw < sp * 0.5) continue;
    const rows = new Uint16Array(ch);
    for (const p of pixels) rows[((p / w) | 0) - minY]++;
    const thick = rows.filter((n) => n >= sp * 0.3).length / ch;
    if (thick >= 0.7) for (const p of pixels) ink[p] = 0;
  }
}

function region(page, system) {
  const sp = system.spacing;
  const y0 = Math.max(0, Math.round(system.treble.top - sp * 6));
  const y1 = Math.min(page.height - 1, Math.round(system.bass.bottom + sp * 6));
  const w = page.width, h = y1 - y0 + 1;
  const ink = page.dark.slice(y0 * w, (y1 + 1) * w);
  const suspects = [];
  fillHoles(ink, w, h, sp, y0, suspects);
  removeWavyLines(ink, w, h, sp);
  for (const staff of [system.treble, system.bass]) {
    const maxRun = staff.thickness + 1;
    for (const line of staff.lines) {
      const ly = Math.round(line) - y0;
      for (let x = 0; x < w; x++) {
        let a = ly, b = ly;
        while (a > 0 && ink[(a - 1) * w + x] && ly - a <= maxRun) a--;
        while (b < h - 1 && ink[(b + 1) * w + x] && b - ly <= maxRun) b++;
        if (b - a + 1 <= maxRun) for (let y = a; y <= b; y++) ink[y * w + x] = 0;
      }
    }
  }
  const at = (x, y) => (x >= 0 && x < w && y >= y0 && y <= y1 ? ink[(y - y0) * w + x] : 0);
  return { at, y0, y1, width: w, suspects };
}

const stepY = (staff, step) => staff.bottom - (step * staff.spacing) / 2;

// ------------------------------------------------------------ 음표머리

function ellipse(a, b) {
  const cos = Math.cos(-0.35), sin = Math.sin(-0.35);
  const points = [];
  for (let y = -Math.ceil(a); y <= a; y++) {
    for (let x = -Math.ceil(a); x <= a; x++) {
      const u = x * cos + y * sin, v = -x * sin + y * cos;
      if ((u / a) ** 2 + (v / b) ** 2 <= 1) points.push([x, y]);
    }
  }
  return points;
}

/** 가로로 긴 덩어리(빔)인지 확인 */
function isBeam(img, x, y, sp) {
  let long = 0;
  for (const dy of [-Math.round(sp * 0.18), 0, Math.round(sp * 0.18)]) {
    let left = 0, right = 0;
    while (left < sp * 3 && img.at(x - left - 1, y + dy)) left++;
    while (right < sp * 3 && img.at(x + right + 1, y + dy)) right++;
    if (left + right > sp * 2.2) long++;
  }
  return long >= 2;
}

/** 오선 밖의 음은 덧줄이 있어야 진짜 음표 (셈여림 글자 등을 거름) */
function hasLedger(img, page, x, staff, step) {
  if (step > -2 && step < 10) return true;
  const sp = staff.spacing;
  const y = Math.round(stepY(staff, step >= 10 ? 10 : -2));
  for (let dy = -2; dy <= 2; dy++) {
    let count = 0, total = 0;
    for (let dx = -Math.round(sp * 0.75); dx <= sp * 0.75; dx++) {
      total++;
      count += page.dark[(y + dy) * page.width + x + dx] ?? 0;
    }
    if (count / total > 0.85) return true;
  }
  return false;
}

function filledHeads(img, page, staff, from, to) {
  const sp = staff.spacing;
  const mask = ellipse(sp * 0.52, sp * 0.38);
  const hits = [];
  const stride = sp > 14 ? 2 : 1;
  for (let step = -6; step <= 15; step++) {
    const y = Math.round(stepY(staff, step));
    for (let x = Math.round(from); x <= to - sp * 0.4; x += stride) {
      if (!img.at(x, y)) continue;
      let count = 0;
      for (const [dx, dy] of mask) count += img.at(x + dx, y + dy);
      const fill = count / mask.length;
      if (fill >= 0.9 && !isBeam(img, x, y, sp)) hits.push({ x, step, fill });
    }
  }
  // 가까운 후보를 묶고, 한 덩어리 안에 3도로 쌓인 음을 나눈다
  hits.sort((a, b) => a.x - b.x);
  const clusters = [];
  for (const hit of hits) {
    const near = clusters.filter(
      (c) => hit.x - c.maxX <= sp * 0.5 && hit.step >= c.minStep - 2 && hit.step <= c.maxStep + 2,
    );
    const target = near[0] ?? { hits: [], maxX: 0, minStep: hit.step, maxStep: hit.step };
    if (!near.length) clusters.push(target);
    for (const other of near.slice(1)) {
      target.hits.push(...other.hits);
      target.minStep = Math.min(target.minStep, other.minStep);
      target.maxStep = Math.max(target.maxStep, other.maxStep);
      clusters.splice(clusters.indexOf(other), 1);
    }
    target.hits.push(hit);
    target.maxX = Math.max(target.maxX, hit.x);
    target.minStep = Math.min(target.minStep, hit.step);
    target.maxStep = Math.max(target.maxStep, hit.step);
  }
  const heads = [];
  for (const c of clusters) {
    if (c.hits.length < 3) continue;
    const x = Math.round(c.hits.reduce((s, h) => s + h.x, 0) / c.hits.length);
    const score = (step) => c.hits.filter((h) => h.step === step).reduce((s, h) => s + h.fill, 0);
    let steps = [];
    if (c.maxStep - c.minStep <= 1) steps = [score(c.minStep) >= score(c.maxStep) ? c.minStep : c.maxStep];
    else {
      for (let s = c.minStep; s <= c.maxStep; s += 2) steps.push(s);
      if (steps.at(-1) !== c.maxStep) steps[steps.length - 1] = c.maxStep;
    }
    for (const step of steps) heads.push({ x, step, weight: score(step) });
  }
  return heads;
}

// ------------------------------------------------------------ 임시표·조표

/** x 구간에서 긴 세로획들을 찾는다 */
function strokes(page, from, to, top, bottom, minLength) {
  const found = [];
  for (let x = Math.round(from); x <= to; x++) {
    let best = null, start = null;
    for (let y = Math.round(top); y <= bottom + 1; y++) {
      if (y <= bottom && page.dark[y * page.width + x]) start ??= y;
      else if (start !== null) {
        if (!best || y - start > best.y1 - best.y0) best = { y0: start, y1: y };
        start = null;
      }
    }
    if (!best || best.y1 - best.y0 < minLength) continue;
    const last = found.at(-1);
    if (last && x - last.x1 <= 1) {
      last.x1 = x;
      last.y0 = Math.min(last.y0, best.y0);
      last.y1 = Math.max(last.y1, best.y1);
    } else found.push({ x0: x, x1: x, ...best });
  }
  return found;
}

/** 음표 왼쪽의 임시표: 1(올림), -1(내림), 0(제자리), null(없음) */
function accidentalAt(page, staff, head) {
  const sp = staff.spacing;
  const y = stepY(staff, head.step);
  const found = strokes(page, head.x - sp * 2.1, head.x - sp * 0.75, y - sp * 2.3, y + sp * 1.8, sp * 1.5)
    // 음표 기둥·마디선처럼 아주 긴 선은 제외
    .filter((s) => s.y1 - s.y0 <= sp * 3.3 && s.x1 - s.x0 < sp * 0.35 && s.y0 < y + sp * 0.3 && s.y1 > y - sp * 0.3);
  const last = found.at(-1);
  if (!last) return null;
  const pair = found.at(-2);
  if (pair && last.x0 - pair.x1 < sp * 0.75) {
    if (Math.abs((pair.y0 + pair.y1 + last.y0 + last.y1) / 4 - y) > sp * 0.45) return null;
    const offset = (last.y0 - pair.y0 + (last.y1 - pair.y1)) / 2;
    return offset > sp * 0.35 ? 0 : 1;
  }
  // 내림표: 세로획 오른쪽 아래에 둥근 배
  let bowl = 0;
  for (let x = last.x1 + 2; x <= last.x1 + sp * 0.8; x++) {
    for (let yy = Math.round(y - sp * 0.2); yy <= y + sp * 0.45; yy++) bowl += page.dark[yy * page.width + x];
  }
  return bowl > sp * sp * 0.12 && last.y0 < y - sp * 1.2 && Math.abs(last.y1 - (y + sp * 0.45)) < sp * 0.4 ? -1 : null;
}

function keySignature(page, system, clef) {
  const staff = system.bass;
  const sp = staff.spacing;
  const shift = clef === "treble" ? 2 : 0; // 높은음자리표는 두 칸 위
  const found = strokes(page, system.x0 + sp * 3.4, system.x0 + sp * 13, staff.top - sp * 2, staff.bottom + sp * 1.2, sp * 1.6)
    .filter((s) => s.y1 - s.y0 <= sp * 3.4 && s.x1 - s.x0 < sp * 0.4);
  const read = (kind) => {
    let count = 0, i = 0, end = system.x0 + sp * 3.6;
    while (i < found.length && count < 7) {
      const s = found[i];
      if (s.x0 - end > sp * 2) break;
      if (kind === "sharp") {
        const t = found[i + 1];
        const y = stepY(staff, SHARP_STEPS[count] + shift);
        if (!t || t.x0 - s.x1 > sp * 0.8 || Math.abs((s.y0 + s.y1 + t.y0 + t.y1) / 4 - y) > sp * 0.45) break;
        end = t.x1;
        i += 2;
      } else {
        const y = stepY(staff, FLAT_STEPS[count] + shift);
        const next = found[i + 1];
        if (Math.abs(s.y1 - (y + sp * 0.4)) > sp * 0.45 || s.y0 > y - sp * 1.2) break;
        if (next && next.x0 - s.x1 < sp * 0.6) break; // 바로 옆에 획이 또 있으면 내림표가 아님
        end = s.x1;
        i += 1;
      }
      count++;
    }
    return { count, end };
  };
  const sharps = read("sharp"), flats = read("flat");
  if (sharps.count >= flats.count) return { fifths: sharps.count, end: sharps.count ? sharps.end + sp * 0.5 : null };
  return { fifths: -flats.count, end: flats.end + sp * 0.9 };
}

function clefOf(page, system) {
  const { bass, spacing: sp } = system;
  const rows = (from, to) => {
    let count = 0;
    for (let y = Math.round(from); y <= to; y++) {
      for (let x = Math.round(system.x0 + sp * 0.8); x <= system.x0 + sp * 3.2; x++) {
        if (page.dark[y * page.width + x]) {
          count++;
          break;
        }
      }
    }
    return count;
  };
  return rows(bass.bottom + sp * 0.5, bass.bottom + sp * 1.8) > sp * 0.6 ? "treble" : "bass";
}

// ------------------------------------------------------------ 박자표

function normalize(at, x0, x1, y0, y1) {
  let minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!at(x, y)) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0) return null;
  const bits = [];
  for (let j = 0; j < 16; j++) {
    for (let i = 0; i < 12; i++) {
      bits.push(at(Math.round(minX + ((i + 0.5) / 12) * (maxX - minX)), Math.round(minY + ((j + 0.5) / 16) * (maxY - minY))) ? 1 : 0);
    }
  }
  return { bits, aspect: (maxX - minX + 1) / (maxY - minY + 1) };
}

let templates;
function digitTemplates() {
  if (templates) return templates;
  const { Glyph } = window.Vex.Flow;
  templates = [2, 3, 4, 6, 8, 9].map((digit) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 100;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    Glyph.renderGlyph(new window.Vex.Flow.CanvasContext(ctx), 30, 55, 90, `timeSig${digit}`);
    const { data } = ctx.getImageData(0, 0, 100, 100);
    return { digit, ...normalize((x, y) => data[(y * 100 + x) * 4 + 3] > 128, 0, 99, 0, 99) };
  });
  return templates;
}

function readDigit(page, img, staff, from, upper, allowed) {
  const sp = staff.spacing;
  const y0 = Math.round(upper ? staff.top - sp * 0.1 : staff.top + sp * 2.05);
  const y1 = Math.round(upper ? staff.top + sp * 1.95 : staff.bottom + sp * 0.1);
  const column = (x) => {
    for (let y = y0; y <= y1; y++) if (img.at(x, y)) return true;
    return false;
  };
  let x0 = Math.round(from);
  while (x0 < from + sp * 3 && !column(x0)) x0++;
  let x1 = x0, gap = 0;
  while (x1 < x0 + sp * 2.5 && gap <= 2) gap = column(++x1) ? 0 : gap + 1;
  x1 -= gap;
  const width = x1 - x0 + 1;
  if (width < sp * 0.8 || width > sp * 2.4) return null;
  const glyph = normalize(img.at, x0, x1, y0, y1);
  if (!glyph) return null;
  let best = null;
  for (const t of digitTemplates().filter((t) => allowed.includes(t.digit))) {
    let both = 0, either = 0;
    t.bits.forEach((bit, i) => {
      both += bit & glyph.bits[i];
      either += bit | glyph.bits[i];
    });
    const score = both / either - Math.abs(t.aspect - glyph.aspect) * 0.2;
    if (!best || score > best.score) best = { digit: t.digit, score, x1 };
  }
  return best?.score > 0.45 ? best : null;
}

function timeSignature(page, img, system, from) {
  const top = readDigit(page, img, system.bass, from, true, [2, 3, 4, 6, 9]);
  const bottom = top && readDigit(page, img, system.bass, from, false, [2, 4, 8]);
  return top && bottom ? { num: top.digit, den: bottom.digit } : null;
}

// ------------------------------------------------------------ 코드 판정

const QUALITIES = [
  ["", [0, 4, 7], 0], ["m", [0, 3, 7], 0], ["dim", [0, 3, 6], 0.15], ["aug", [0, 4, 8], 0.4],
  ["sus4", [0, 5, 7], 0.4], ["sus2", [0, 2, 7], 0.55],
  ["7", [0, 4, 7, 10], 0.2], ["maj7", [0, 4, 7, 11], 0.3], ["m7", [0, 3, 7, 10], 0.25],
  ["m7b5", [0, 3, 6, 10], 0.4], ["dim7", [0, 3, 6, 9], 0.35], ["6", [0, 4, 7, 9], 0.6], ["m6", [0, 3, 7, 9], 0.65],
];

function noteName(pc, spellings, fifths) {
  if (spellings.has(pc)) return spellings.get(pc);
  const natural = SEMITONE.indexOf(pc);
  if (natural >= 0) return LETTERS[natural];
  return fifths >= 0 ? `${LETTERS[SEMITONE.indexOf(pc - 1)]}#` : `${LETTERS[SEMITONE.indexOf(mod(pc + 1, 12))]}b`;
}

/** 왼손 음들(모자라면 오른손 참고)에서 코드를 정한다 */
export function nameChord(bass, treble, fifths) {
  if (!bass.length) return null;
  const weight = new Array(12).fill(0);
  const spellings = new Map();
  for (const note of [...treble, ...bass]) spellings.set(note.pc, note.name);
  for (const note of bass) weight[note.pc] += 1;
  const low = bass.reduce((a, b) => (b.midi < a.midi ? b : a));
  weight[low.pc] += 1;
  const total = weight.reduce((a, b) => a + b, 0);
  const incomplete = new Set(bass.map((n) => n.pc)).size < 3;
  const support = new Array(12).fill(0);
  if (incomplete) for (const note of treble) support[note.pc] = 1;

  const tonic = mod(fifths * 7, 12);
  const scale = new Set(SEMITONE.map((s) => mod(tonic + s, 12)));

  let best = null, second = null;
  for (let root = 0; root < 12; root++) {
    for (const [suffix, intervals, penalty] of QUALITIES) {
      const tones = intervals.map((i) => mod(root + i, 12));
      let score = -penalty;
      let inside = 0;
      for (let pc = 0; pc < 12; pc++) {
        if (!weight[pc]) continue;
        if (tones.includes(pc)) inside += weight[pc];
        else score -= (weight[pc] / total) * 4;
      }
      score += (inside / total) * 3;
      tones.forEach((pc, i) => {
        if (weight[pc]) score += 0.6;
        else if (support[pc]) score += 0.4;
        else score -= intervals[i] === 7 ? 0.25 : intervals.length > 3 && i === 3 ? 1.2 : 0.65;
      });
      if (!weight[root]) score -= 0.8;
      if (root === low.pc) score += 0.7;
      if (tones.every((pc) => scale.has(pc))) score += 0.35;
      const candidate = { score, root, suffix, tones, foreign: 1 - inside / total };
      if (!best || score > best.score) [best, second] = [candidate, best];
      else if (!second || score > second.score) second = candidate;
    }
  }
  let symbol = noteName(best.root, spellings, fifths) + best.suffix;
  if (low.pc !== best.root && best.tones.includes(low.pc)) symbol += `/${low.name}`;
  return { symbol, score: best.score, foreign: best.foreign, margin: best.score - (second?.score ?? -9), count: bass.length };
}

// ------------------------------------------------------------ 전체

function inkIn(img, staff, x0, x1) {
  let count = 0;
  const top = Math.round(staff.top - staff.spacing * 3), bottom = Math.round(staff.bottom + staff.spacing * 3);
  for (let y = top; y <= bottom; y++) for (let x = Math.round(x0); x <= x1; x++) count += img.at(x, y);
  return count;
}

function readNotes(page, img, staff, from, to, clef, fifths) {
  const found = filledHeads(img, page, staff, from, to).filter((head) => hasLedger(img, page, head.x, staff, head.step));
  // 같은 자리에서 한 칸 차이 나는 것은 겹쳐 잡힌 것 (진짜 2도 화음은 옆으로 어긋남)
  const heads = [];
  for (const head of found.sort((a, b) => b.weight - a.weight)) {
    if (!heads.some((o) => Math.abs(o.step - head.step) <= 1 && Math.abs(o.x - head.x) < staff.spacing * 0.8)) heads.push(head);
  }
  heads.sort((a, b) => a.x - b.x);
  // 올림표 구멍을 메워서 생긴 가짜 음표: 바로 오른쪽(0.5~2칸)에 진짜 음표가 따라붙는다
  const sp = staff.spacing;
  const isAccidental = (head) => {
    const y = stepY(staff, head.step);
    const hole = img.suspects.find((s) => head.x >= s.x0 - sp * 0.6 && head.x <= s.x1 + sp * 0.6 && Math.abs(s.y - y) < sp * 0.85);
    return hole && heads.some((o) => o !== head && o.x - head.x > sp * 0.5 && o.x - head.x < sp * 2.1 && Math.abs(o.step - head.step) <= 1);
  };
  for (let i = heads.length - 1; i >= 0; i--) if (isAccidental(heads[i])) heads.splice(i, 1);
  const bottomIndex = clef === "bass" ? 2 * 7 + 4 : 4 * 7 + 2; // G2, E4
  const altered = new Map(); // 마디 안에서 임시표 유지
  const notes = [];
  for (const head of heads) {
    const index = bottomIndex + head.step;
    const letter = mod(index, 7), octave = Math.floor(index / 7);
    const accidental = accidentalAt(page, staff, head);
    if (accidental !== null) altered.set(index, accidental);
    let alter = altered.get(index);
    if (alter === undefined) {
      alter = fifths > 0 && SHARP_ORDER.slice(0, fifths).includes(letter) ? 1
        : fifths < 0 && FLAT_ORDER.slice(0, -fifths).includes(letter) ? -1 : 0;
    }
    const midi = (octave + 1) * 12 + SEMITONE[letter] + alter;
    notes.push({ x: head.x, step: head.step, midi, pc: mod(midi, 12), name: LETTERS[letter] + ({ 1: "#", "-1": "b" }[alter] ?? "") });
  }
  return notes;
}

/**
 * @param options { keyFifths, time: "4/4" } — 없으면 악보에서 읽음
 * @returns AI 판독 결과와 같은 모양의 데이터
 */
/**
 * 왼손 음들을 세로줄(같이 치는 음)로 묶고, 코드가 바뀌는 곳에서 나눈다.
 * 한 코드가 되도록 많은 음을 설명하는 분할 중 가장 좋은 것을 동적 계획법으로 찾는다.
 */
function splitChords(bass, treble, fifths, sp) {
  if (!bass.length) return [];
  const columns = [];
  for (const note of [...bass].sort((a, b) => a.x - b.x)) {
    const last = columns.at(-1);
    if (last && note.x - last.x1 <= sp * 0.9) {
      last.notes.push(note);
      last.x1 = note.x;
    } else columns.push({ x0: note.x, x1: note.x, notes: [note] });
  }
  const spanOf = (i, j) => {
    const notes = columns.slice(i, j).flatMap((c) => c.notes);
    const x0 = columns[i].x0, x1 = columns[j - 1].x1;
    const support = treble.filter((n) => n.x >= x0 - sp * 0.5 && n.x <= x1 + sp * 0.5);
    const chord = nameChord(notes, support, fifths);
    return { notes, chord, x: x0, value: chord.score * notes.length, pcs: new Set(notes.map((n) => n.pc)).size };
  };
  const n = columns.length;
  const cache = new Map();
  const get = (i, j) => cache.get(i * 100 + j) ?? (cache.set(i * 100 + j, spanOf(i, j)), cache.get(i * 100 + j));
  const PENALTY = 7;
  // best[k] = 앞 k개 세로줄을 나눈 최고 점수
  const best = [{ value: 0, cut: -1, count: 0 }];
  for (let k = 1; k <= n; k++) {
    let top = null;
    for (let i = 0; i < k; i++) {
      if (!best[i]) continue;
      const seg = get(i, k);
      // 두 번째 이후 조각은 서로 다른 음이름 3개 이상이어야 코드로 인정
      if (i > 0 && seg.pcs < 3) continue;
      if (best[i].count >= 4) continue;
      const value = best[i].value + seg.value - (i > 0 ? PENALTY : 0);
      if (!top || value > top.value) top = { value, cut: i, count: best[i].count + 1 };
    }
    best[k] = top;
  }
  // 첫 조각도 3음 이상이 아니면 나누지 않고 통째로 하나의 코드
  const result = [];
  for (let k = n; k > 0; k = best[k].cut) result.unshift(get(best[k].cut, k));
  if (result.length > 1 && result[0].pcs < 3) return [get(0, n)];
  // 같은 코드가 이어지면 합친다
  const merged = [];
  for (const seg of result) {
    if (merged.at(-1)?.chord.symbol === seg.chord.symbol) merged.at(-1).notes.push(...seg.notes);
    else merged.push(seg);
  }
  return merged;
}

export function recognize(page, layout, options = {}) {
  if (!layout.systems.length) return { keyFifths: 0, timeNum: 4, timeDen: 4, timeSignatureVisible: false, measures: [] };
  const regions = layout.systems.map((system) => {
    return region(page, system);
  });
  const clefs = layout.systems.map((system) => clefOf(page, system));
  const keys = layout.systems.map((system, s) => keySignature(page, system, clefs[s]));
  const first = layout.systems[0];
  const detectedKey = keys[0]?.fifths ?? 0;
  const keyFifths = options.keyFifths ?? detectedKey;
  const timeFrom = keys[0]?.end ?? first.x0 + first.spacing * 3.9;
  const detected = timeSignature(page, regions[0], first, timeFrom);
  const [timeNum, timeDen] = options.time ? options.time.split("/").map(Number) : detected ? [detected.num, detected.den] : [4, 4];
  const length = (timeNum * 4) / timeDen;

  const widths = layout.measures.map((m) => m.x1 - m.x0).sort((a, b) => a - b);
  const typical = widths[widths.length >> 1];

  const measures = layout.measures.map((m) => {
    const system = layout.systems[m.system];
    const img = regions[m.system];
    const clef = clefs[m.system];
    const start = contentStart(page, system, m, detectedKey, Boolean(detected) && m.system === 0);
    const bass = readNotes(page, img, system.bass, start, m.x1, clef, keyFifths);
    const treble = readNotes(page, img, system.treble, start, m.x1, "treble", keyFifths);

    const segments = splitChords(bass, treble, keyFifths, system.spacing);
    const span = Math.max(1, m.x1 - start);
    let lastBeat = -1;
    const chords = [];
    segments.forEach((seg, i) => {
      // 음의 가로 위치를 박자로 환산 (가장 가까운 박)
      let beat = i === 0 ? 0 : Math.round(((seg.x - start) / span) * length);
      if (beat <= lastBeat || beat >= length) return; // 너무 가까운 변화는 앞 코드에 흡수
      lastBeat = beat;
      chords.push({ symbol: seg.chord.symbol, beat, x: Math.max(start, seg.x - system.spacing * 0.7) });
    });
    const unexplained = !bass.length && inkIn(img, system.bass, start, m.x1) > system.spacing ** 2 * 3;
    const doubtful = segments.length
      ? segments.some((seg) => seg.chord.margin < 1.4 || seg.chord.foreign > 0.08 || new Set(seg.notes.map((n) => n.pc)).size < 2)
      : unexplained;

    // 첫 마디가 유난히 좁으면 못갖춘마디
    const pickup = m.id === 1 && m.x1 - start < typical * 0.5;
    return { id: m.id, clef, length, pickup, chords, onsets: [], leftHand: [], notes: bass, uncertain: doubtful && !pickup };
  });

  return { keyFifths, timeNum, timeDen, timeSignatureVisible: Boolean(detected), measures };
}
