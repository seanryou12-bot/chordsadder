// 코드 기호로부터 쉬운 왼손 반주를 규칙대로 만듭니다 (API 키 불필요).

const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const SEMITONE = [0, 2, 4, 5, 7, 9, 11];
const mod = (n, m) => ((n % m) + m) % m;

// [근음에서의 반음 수, 음이름 몇 칸]
const R = [0, 0], M2 = [2, 1], m3 = [3, 2], M3 = [4, 2], P4 = [5, 3], d5 = [6, 4], P5 = [7, 4], A5 = [8, 4],
  M6 = [9, 5], d7 = [9, 6], m7 = [10, 6], M7 = [11, 6];
const SHAPES = {
  "": [R, M3, P5], m: [R, m3, P5], dim: [R, m3, d5], aug: [R, M3, A5], sus4: [R, P4, P5], sus2: [R, M2, P5],
  7: [R, M3, P5, m7], maj7: [R, M3, P5, M7], m7: [R, m3, P5, m7], m7b5: [R, m3, d5, m7], dim7: [R, m3, d5, d7],
  6: [R, M3, P5, M6], m6: [R, m3, P5, M6],
};

export function parseChord(symbol) {
  const m = symbol.replaceAll("♯", "#").replaceAll("♭", "b").match(/^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?$/);
  if (!m) return null;
  const [, letter, sign, quality, bassLetter, bassSign] = m;
  const pitch = (l, s) => ({ letter: LETTERS.indexOf(l), semitone: SEMITONE[LETTERS.indexOf(l)] + (s === "#" ? 1 : s === "b" ? -1 : 0) });
  const shape = SHAPES[quality] ?? (/^m(?!aj)/.test(quality) ? SHAPES.m : SHAPES[""]);
  return { root: pitch(letter, sign), shape, bass: bassLetter ? pitch(bassLetter, bassSign) : null };
}

/** midi 높이와 음이름 칸으로 "F#3" 형태를 만든다 */
function spell(midi, letter) {
  let alter = mod(midi - SEMITONE[letter], 12);
  if (alter > 6) alter -= 12;
  const octave = Math.floor((midi - alter) / 12) - 1;
  return LETTERS[letter] + (["bb", "b", "", "#", "##"][alter + 2] ?? "") + octave;
}

/** 코드를 낮은 음역의 실제 음들로 */
function voicing({ root, shape, bass }) {
  let base = 36 + mod(root.semitone, 12); // C2~B2
  if (base < 40) base += 12; // 너무 낮으면 한 옥타브 위 (E2~D#3)
  const tone = ([semitones, steps], octave = 0) => spell(base + semitones + octave * 12, mod(root.letter + steps, 7));
  const tones = shape.map((interval) => tone(interval));
  let lowest = tones[0];
  if (bass) {
    let midi = 36 + mod(bass.semitone, 12);
    if (midi < 40) midi += 12;
    lowest = spell(midi, bass.letter);
  }
  return { low: lowest, third: tones[1], fifth: tones[2], seventh: tones[3], octave: tone(R, 1), tones };
}

const VALUES = [[4, "w", 0], [3, "h", 1], [2, "h", 0], [1.5, "q", 1], [1, "q", 0], [0.75, "8", 1], [0.5, "8", 0], [0.25, "16", 0], [0.125, "32", 0]];

const event = (pitches, [, duration, dots], tie = false) => ({ pitches, duration, dots, triplet: false, tie });

/** 길이만큼 한 음(화음)을 채움 */
function hold(pitches, length) {
  const events = [];
  let left = length;
  while (left > 0.1) {
    const value = VALUES.find((v) => v[0] <= left + 0.001);
    left -= value[0];
    events.push(event(pitches, value, left > 0.1));
  }
  return events;
}

/** sequence를 unit 길이씩 반복해 length를 채움 */
function pattern(sequence, unit, length) {
  const events = [];
  let left = length, i = 0;
  while (left >= unit - 0.001) {
    events.push(...hold(sequence[i++ % sequence.length], unit));
    left -= unit;
  }
  if (left > 0.1) events.push(...hold(sequence[0], left));
  return events;
}

function accompany(style, chord, length, time) {
  const v = voicing(chord);
  const compound = time.den === 8 && time.num % 3 === 0;
  const block = v.tones.length > 3 ? [v.low, v.third, v.seventh] : [v.low, v.fifth, v.octave];
  const triad = [v.third, v.fifth].filter(Boolean);
  switch (style) {
    case "root":
      return hold([v.low], length);
    case "block":
      return pattern([block], compound ? 1.5 : 1, length);
    case "arpeggio":
      return compound
        ? pattern([[v.low], [v.fifth], [v.octave]], 0.5, length)
        : pattern([[v.low], [v.fifth], [v.octave], [v.fifth]], 0.5, length);
    case "alberti":
      return pattern([[v.low], [v.fifth], [v.third], [v.fifth]], 0.5, length);
    default: // 자동: 박자에 어울리는 모양
      if (compound) return pattern([[v.low], [v.fifth], [v.octave]], 0.5, length);
      if (time.num === 3) return pattern([[v.low], triad, triad], 1, length);
      return length >= 4 ? pattern([[v.low], [v.fifth], [v.octave], [v.fifth]], 1, length) : pattern([[v.low], [v.fifth]], 1, length);
  }
}

/** @returns Map<마디id, {chords, leftHand}> */
export function arrange(analysis, style) {
  const time = { num: analysis.timeNum, den: analysis.timeDen };
  const replaced = new Map();
  const last = analysis.measures.findLast((m) => m.chords.length)?.id;
  for (const measure of analysis.measures) {
    const parsed = measure.chords.map((c) => ({ ...c, chord: parseChord(c.symbol) }));
    if (measure.pickup || !parsed.length || parsed.some((c) => !c.chord)) continue;
    const leftHand = parsed.flatMap((c, i) => {
      const from = i === 0 ? 0 : c.beat;
      const to = parsed[i + 1]?.beat ?? measure.length;
      // 곡의 마지막 마디는 길게 눌러 마무리
      if (measure.id === last && i === parsed.length - 1) {
        const v = voicing(c.chord);
        return hold(style === "root" ? [v.low] : [v.low, v.fifth, v.octave], to - from);
      }
      return accompany(style, c.chord, to - from, time);
    });
    replaced.set(measure.id, { chords: measure.chords, leftHand });
  }
  return replaced;
}
