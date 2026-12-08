// 원본 이미지 위에 코드 기호와 새 왼손 음표를 그립니다.
import { beatMapper, contentStart } from "./detect.js";

const VF = () => window.Vex.Flow;
const KEYS = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const BASE = { w: 4, h: 2, q: 1, 8: 0.5, 16: 0.25, 32: 0.125 };

const eventLength = (e) => BASE[e.duration] * (2 - 0.5 ** e.dots) * (e.triplet ? 2 / 3 : 1);

// ------------------------------------------------------------ 원본 왼손 지우기

/**
 * 한 마디의 아래 오선에 속한 기호만 지운다.
 * 오선을 뺀 연결 덩어리를 찾아, 왼손에 속하는 덩어리만 흰색으로 칠한 뒤 오선을 복원한다.
 * 위 오선에 닿는 것, 두 오선 사이의 셈여림·글자 등은 그대로 둔다.
 */
function eraseLeftHand(ctx, page, system, x0, x1) {
  const { treble, bass, spacing: sp } = system;
  const left = Math.max(0, Math.round(x0)), right = Math.min(page.width - 1, Math.round(x1));
  const top = Math.round(treble.top - sp), bottom = Math.min(page.height - 1, system.bandBottom);
  const y0 = Math.max(0, top);
  const w = right - left + 1, h = bottom - y0 + 1;
  if (w <= 0 || h <= 0) return;

  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) ink[y * w + x] = page.lum[(y + y0) * page.width + x + left] < 215 ? 1 : 0;
  }
  // 오선 제거: 선 위치에서 세로 두께가 선만큼인 픽셀만 지움
  for (const staff of [treble, bass]) {
    const maxRun = staff.thickness + 2;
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

  const seen = new Uint8Array(w * h);
  const erase = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    const pixels = [start];
    seen[start] = 1;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k], px = p % w, py = (p / w) | 0;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      // 오선을 지우며 생긴 1~2px 틈은 이어서 본다
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy, n = ny * w + nx;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[n] || !ink[n]) continue;
          seen[n] = 1;
          pixels.push(n);
        }
      }
    }
    const cTop = minY + y0, cBottom = maxY + y0;
    const cw = maxX - minX + 1, ch = cBottom - cTop + 1;
    const touchesTreble = cTop <= treble.bottom + sp * 0.3;
    const touchesBass = cBottom >= bass.top - sp * 0.3 && cTop <= bass.bottom + sp * 0.3;
    const distance = Math.max(bass.top - cBottom, cTop - bass.bottom, 0);
    const noteLike = ch <= sp * 1.4 && cw <= sp * 2.6; // 덧줄 위 온음표, 점, 덧줄 등
    const slurLike = cw > sp * 2.5 && ch > sp * 0.4 && pixels.length < cw * ch * 0.3;
    if (touchesBass && !touchesTreble) erase.push(pixels);
    else if (touchesBass && touchesTreble) {
      // 두 오선에 걸친 덩어리(교차 빔 등)는 아래쪽 절반만 지움
      const middle = (treble.bottom + bass.top) / 2 - y0;
      erase.push(pixels.filter((p) => ((p / w) | 0) > middle));
    } else if (!touchesTreble && distance <= sp * 2 && (noteLike || slurLike)) erase.push(pixels);
  }

  ctx.save();
  ctx.fillStyle = "#fff";
  for (const pixels of erase) {
    for (const p of pixels) ctx.fillRect(left + (p % w) - 1, y0 + ((p / w) | 0) - 1, 3, 3);
  }
  // 오선 복원: 원본 선의 행별 농도를 그대로 사용 (두께·안티앨리어싱 유지)
  for (const line of bass.lines) {
    const half = Math.ceil(bass.thickness / 2) + 1;
    for (let row = Math.floor(line) - half; row <= Math.ceil(line) + half; row++) {
      const samples = [];
      for (let x = system.x0; x <= system.x1; x += 3) samples.push(page.lum[row * page.width + Math.round(x)]);
      samples.sort((a, b) => a - b);
      const shade = samples[Math.floor(samples.length * 0.6)];
      if (shade >= 245) continue; // 선이 아닌 행
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(left, row, w, 1);
    }
  }
  ctx.restore();
}

// ------------------------------------------------------------ 새 왼손 그리기

function vexNote(event, clef) {
  const { StaveNote, Dot } = VF();
  const rest = event.pitches.length === 0;
  const keys = rest
    ? [clef === "bass" ? "d/3" : "b/4"]
    : [...event.pitches]
        .sort((a, b) => midi(a) - midi(b))
        .map((p) => {
          const m = p.match(/^([A-G])(bb|##|b|#)?(\d)$/);
          return `${m[1].toLowerCase()}${m[2] ?? ""}/${m[3]}`;
        });
  const note = new StaveNote({
    keys,
    duration: event.duration + (rest ? "r" : ""),
    dots: event.dots,
    clef,
    auto_stem: true,
  });
  for (let i = 0; i < event.dots; i++) Dot.buildAndAttach([note], { all: true });
  return note;
}

function midi(pitch) {
  const m = pitch.match(/^([A-G])(bb|##|b|#)?(\d)$/);
  const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
  const alter = { bb: -2, b: -1, "#": 1, "##": 2 }[m[2]] ?? 0;
  return (Number(m[3]) + 1) * 12 + step + alter;
}

function drawLeftHand(ctx, system, data, xOf, x0, x1, analysis) {
  const { Stave, Voice, Formatter, Accidental, Beam, Tuplet, StaveTie, CanvasContext, Fraction } = VF();
  const { bass } = system;
  const scale = bass.spacing / 10; // VexFlow의 오선 간격은 10
  const vctx = new CanvasContext(ctx);


  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = "#000";
  ctx.scale(scale, scale);

  const stave = new Stave(x0 / scale, 0, (x1 - x0) / scale);
  stave.setY(bass.top / scale - stave.getYForLine(0));
  stave.setContext(vctx);

  const events = data.leftHand;
  const notes = events.map((e) => vexNote(e, data.clef));
  notes.forEach((n) => n.setStave(stave));

  const tuplets = [];
  for (let i = 0; i < events.length; i++) {
    if (!events[i].triplet) continue;
    const group = [];
    const unit = eventLength(events[i]);
    let total = 0;
    while (i < events.length && events[i].triplet) {
      group.push(notes[i]);
      total += eventLength(events[i]);
      if (total >= unit * 3 - 0.001) break;
      i++;
    }
    if (group.length > 1) tuplets.push(new Tuplet(group, { num_notes: 3, notes_occupied: 2 }));
  }

  const voice = new Voice({ num_beats: analysis.timeNum, beat_value: analysis.timeDen });
  voice.setMode(Voice.Mode.SOFT).addTickables(notes);
  Accidental.applyAccidentals([voice], KEYS[Math.max(-7, Math.min(7, analysis.keyFifths)) + 7]);

  const compound = analysis.timeDen === 8 && analysis.timeNum % 3 === 0;
  const beams = Beam.generateBeams(notes, {
    groups: [compound ? new Fraction(3, 8) : new Fraction(1, 4)],
  });

  new Formatter().joinVoices([voice]).format([voice], Math.max(20, (x1 - x0) / scale - 20));

  // 원본의 박자 위치에 맞춰 각 음표를 이동
  let beat = 0;
  notes.forEach((note, i) => {
    const tick = note.getTickContext();
    const target = xOf(beat) / scale - note.getGlyphWidth() / 2;
    tick.setX(tick.getX() + (target - note.getNoteHeadBeginX()));
    beat += eventLength(events[i]);
  });

  voice.draw(vctx, stave);
  beams.forEach((b) => b.setContext(vctx).draw());
  tuplets.forEach((t) => t.setContext(vctx).draw());
  events.forEach((e, i) => {
    if (!e.tie || !e.pitches.length) return;
    const indices = e.pitches.map((_, k) => k);
    new StaveTie({ first_note: notes[i], last_note: notes[i + 1] ?? null, first_indices: indices, last_indices: indices })
      .setContext(vctx)
      .draw();
  });
  ctx.restore();
}

// ------------------------------------------------------------ 코드 기호

const pretty = (symbol) =>
  symbol.replace(/([A-G])b/g, "$1♭").replace(/([A-G])#/g, "$1♯").replace(/b(5|9|13)/g, "♭$1").replace(/#(5|9|11)/g, "♯$1");

/** (x0..x1, from..to) 영역에서 가장 위에 있는 잉크의 y */
function inkTop(page, x0, x1, from, to) {
  const left = Math.max(0, Math.round(x0)), right = Math.min(page.width - 1, Math.round(x1));
  for (let y = Math.max(0, Math.round(from)); y < to; y++) {
    for (let x = left; x <= right; x++) if (page.dark[y * page.width + x]) return y;
  }
  return to;
}

function placeChords(ctx, page, layout, measures, mappers, position) {
  const placed = [];
  layout.systems.forEach((system, s) => {
    const sp = system.spacing;
    const size = Math.round(sp * 1.9);
    ctx.font = `600 ${size}px "Segoe UI", "Malgun Gothic", sans-serif`;
    const labels = [];
    for (const m of layout.measures.filter((m) => m.system === s)) {
      let prevRight = 0;
      for (const chord of measures.get(m.id)?.chords ?? []) {
        const text = pretty(chord.symbol);
        const width = ctx.measureText(text).width;
        const x = Math.max(chord.x ?? mappers.get(m.id)(chord.beat) - sp * 0.6, prevRight);
        prevRight = x + width + sp * 0.5;
        labels.push({ text, x, width });
      }
    }
    if (!labels.length) return;
    // 한 시스템의 코드는 같은 높이에 놓고, 음표를 피해 위로 올린다
    const staff = position === "above" ? system.treble : system.bass;
    const limit = position === "above" ? system.bandTop : system.treble.bottom + sp * 0.5;
    const highest = Math.min(
      ...labels.map((l) => inkTop(page, l.x, l.x + l.width, Math.max(limit, staff.top - sp * 7), staff.top - sp * 0.4)),
    );
    const baseline = Math.min(staff.top - sp * 1.2, highest - sp * 0.6);
    for (const l of labels) placed.push({ ...l, y: baseline, size });
  });
  return placed;
}

// ------------------------------------------------------------ 전체 렌더

/** 원본 아래 여백에 그려진 것이 있으면 그만큼만 높이를 늘린다. */
function usedHeight(ctx, width, base, full) {
  const { data } = ctx.getImageData(0, base, width, full - base);
  for (let i = data.length - 4; i >= 0; i -= 4) {
    if (data[i] < 200) return Math.min(full, base + Math.floor(i / 4 / width) + 6);
  }
  return base;
}

/**
 * @param page      detect.prepare() 결과 (원본)
 * @param layout    detect.detectLayout() 결과
 * @param analysis  AI 판독 결과
 * @param replaced  Map<마디id, {chords, leftHand}> — 새 왼손으로 바꿀 마디
 */
export function renderScore(page, layout, analysis, { replaced = new Map(), showChords = true, chordPosition = "above" }) {
  const measures = new Map(analysis.measures.map((m) => [m.id, { ...m, ...replaced.get(m.id) }]));

  const work = document.createElement("canvas");
  work.width = page.width;
  const extra = Math.ceil((layout.systems.at(-1)?.spacing ?? 10) * 8); // 아래로 넘치는 기호용 여백
  work.height = page.height + extra;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, work.width, work.height);
  ctx.drawImage(page.canvas, 0, 0);

  const mappers = new Map();
  const failed = [];
  for (const m of layout.measures) {
    const system = layout.systems[m.system];
    const data = measures.get(m.id);
    if (!data) continue;
    const start = contentStart(page, system, m, analysis.keyFifths, analysis.timeSignatureVisible && m.system === 0);
    const xOf = beatMapper(page, system, start, m.x1, data.length, data.onsets);
    mappers.set(m.id, xOf);
    if (!replaced.has(m.id)) continue;

    const bandTop = Math.max(0, system.bandTop);
    const backup = ctx.getImageData(0, bandTop, work.width, system.bandBottom - bandTop + 1);
    try {
      eraseLeftHand(ctx, page, system, start, m.x1);
      drawLeftHand(ctx, system, data, xOf, start, m.x1, analysis);
    } catch (error) {
      console.error(`${m.id}번 마디를 그리지 못했습니다`, error);
      ctx.putImageData(backup, 0, bandTop);
      failed.push(m.id);
    }
  }

  const labels = showChords ? placeChords(ctx, page, layout, measures, mappers, chordPosition) : [];
  const height = usedHeight(ctx, work.width, page.height, work.height);
  // 맨 윗줄 코드가 이미지 밖으로 나가면 위 여백을 늘림
  const pad = Math.max(0, Math.ceil(-Math.min(0, ...labels.map((l) => l.y - l.size))));
  const out = document.createElement("canvas");
  out.width = work.width;
  out.height = height + pad;
  const o = out.getContext("2d");
  o.fillStyle = "#fff";
  o.fillRect(0, 0, out.width, out.height);
  o.drawImage(work, 0, pad);
  o.fillStyle = "#1d4ed8";
  o.textBaseline = "alphabetic";
  for (const l of labels) {
    o.font = `600 ${l.size}px "Segoe UI", "Malgun Gothic", sans-serif`;
    o.fillText(l.text, l.x, l.y + pad);
  }
  return { canvas: out, failed, top: pad };
}
