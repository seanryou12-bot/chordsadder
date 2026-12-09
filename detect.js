// 악보 이미지의 위치 정보(오선, 마디선, 음표 위치)를 픽셀에서 직접 찾습니다.

/**
 * 스캔·캡처가 살짝 기울어진 경우 오선이 수평이 되도록 돌린다.
 * 오선처럼 긴 가로줄이 많을수록 가로 방향 합계가 뾰족해지는 성질을 이용.
 */
export function deskew(image) {
  const scale = Math.min(1, 1100 / image.width);
  const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.fillStyle = "#fff";
  sctx.fillRect(0, 0, w, h);
  sctx.drawImage(image, 0, 0, w, h);
  const { data } = sctx.getImageData(0, 0, w, h);
  const xs = [], ys = [];
  for (let i = 0; i < w * h; i++) {
    if ((data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000 < 215) {
      xs.push(i % w);
      ys.push((i / w) | 0);
    }
  }
  const hist = new Float64Array(h + w + 4);
  const score = (degrees) => {
    const t = Math.tan((degrees * Math.PI) / 180);
    hist.fill(0);
    for (let i = 0; i < xs.length; i++) hist[Math.round(ys[i] - xs[i] * t + w)]++;
    let sum = 0;
    for (const v of hist) sum += v * v;
    return sum;
  };
  let best = 0, bestScore = score(0);
  const search = (center, range, step) => {
    for (let a = center - range; a <= center + range + 1e-9; a += step) {
      const s = score(a);
      if (s > bestScore * 1.0005) [best, bestScore] = [a, s];
    }
  };
  search(0, 2, 0.1);
  const coarse = best;
  search(coarse, 0.1, 0.01);
  if (Math.abs(best) < 0.04) return { image, angle: 0 };

  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((-best * Math.PI) / 180);
  ctx.drawImage(image, -image.width / 2, -image.height / 2);
  return { image: canvas, angle: best };
}

/** 이미지를 작업용 캔버스로 만들고 흑백 이진 데이터를 만든다. */
export function prepare(image, scale = 1) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; // 투명 배경 PNG 대비
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  const { width, height } = canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  const lum = new Uint8Array(width * height);
  for (let i = 0; i < lum.length; i++) {
    lum[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  }
  const dark = new Uint8Array(width * height);
  for (let i = 0; i < lum.length; i++) dark[i] = lum[i] < 170 ? 1 : 0;
  // 오선·마디선은 연한 회색인 경우가 많아 기준을 느슨하게
  const line = new Uint8Array(width * height);
  for (let i = 0; i < lum.length; i++) line[i] = lum[i] < 215 ? 1 : 0;
  return { canvas, width, height, dark, line, lum };
}

function longestRun(page, y) {
  const { line, width } = page;
  let best = 0, run = 0, gap = 0, start = 0, bestStart = 0, end = 0;
  for (let x = 0; x < width; x++) {
    if (line[y * width + x]) {
      if (!run) start = x;
      run = x - start + 1;
      gap = 0;
      if (run > best) [best, bestStart, end] = [run, start, x];
    } else if (++gap > 2) run = 0;
  }
  return { length: best, x0: bestStart, x1: end };
}

function findStaves(page) {
  const rows = [];
  for (let y = 0; y < page.height; y++) {
    const run = longestRun(page, y);
    if (run.length > page.width * 0.35) rows.push({ y, ...run });
  }
  // 연속된 행을 하나의 선으로 묶기
  const lines = [];
  for (const row of rows) {
    const last = lines.at(-1);
    if (last && row.y - last.bottom <= 1) {
      last.bottom = row.y;
      last.x0 = Math.min(last.x0, row.x0);
      last.x1 = Math.max(last.x1, row.x1);
    } else lines.push({ top: row.y, bottom: row.y, x0: row.x0, x1: row.x1 });
  }
  for (const line of lines) {
    line.y = (line.top + line.bottom) / 2;
    line.thickness = line.bottom - line.top + 1;
  }
  // 간격이 일정한 5줄 = 오선
  const staves = [];
  for (let i = 0; i + 4 < lines.length; ) {
    const five = lines.slice(i, i + 5);
    const gaps = five.slice(1).map((l, k) => l.y - five[k].y);
    const spacing = (five[4].y - five[0].y) / 4;
    if (spacing >= 4 && gaps.every((g) => Math.abs(g - spacing) <= Math.max(1.6, spacing * 0.18))) {
      staves.push({
        lines: five.map((l) => l.y),
        thickness: Math.round(five.reduce((s, l) => s + l.thickness, 0) / 5) || 1,
        spacing,
        top: five[0].y,
        bottom: five[4].y,
        x0: Math.min(...five.map((l) => l.x0)),
        x1: Math.max(...five.map((l) => l.x1)),
      });
      i += 5;
    } else i++;
  }
  return staves;
}

function columnCoverage(page, x, top, bottom) {
  let count = 0;
  const from = Math.round(top), to = Math.round(bottom);
  for (let y = from; y <= to; y++) {
    // 1px 기울어짐은 허용
    const i = y * page.width + x;
    if (page.line[i] || page.line[i - 1] || page.line[i + 1]) count++;
  }
  return count / (to - from + 1);
}

/** 오선 줄을 제외하고 해당 열에 잉크가 있는 비율 */
function sideInk(page, x, staves) {
  let ink = 0, total = 0;
  for (const staff of staves) {
    for (let y = Math.round(staff.top); y <= staff.bottom; y++) {
      if (staff.lines.some((l) => Math.abs(y - l) <= staff.thickness / 2 + 0.6)) continue;
      total++;
      ink += page.dark[y * page.width + x] ?? 0;
    }
  }
  return ink / (total || 1);
}

function findBarlines(page, treble, bass) {
  const sp = treble.spacing;
  const xs = [];
  const from = Math.max(1, treble.x0 - 2), to = Math.min(page.width - 2, treble.x1 + 2);
  // 마디선은 오선 끝(맨 위 줄·맨 아래 줄)에서 딱 멈춘다. 높은 음의 기둥은 오선 밖의 음표머리까지 이어진다.
  const endsAtStaff = (x) => {
    const gap = Math.max(2, Math.round(sp * 0.3));
    for (const [edge, dir] of [[treble.top, -1], [bass.bottom, 1]]) {
      for (let d = gap; d <= gap + Math.round(sp * 0.5); d++) {
        const i = Math.round(edge + dir * d) * page.width + x;
        if (page.dark[i] || page.dark[i - 1] || page.dark[i + 1]) return false;
      }
    }
    return true;
  };
  for (let x = from; x <= to; x++) {
    if (columnCoverage(page, x, treble.top, treble.bottom) >= 0.98 &&
        columnCoverage(page, x, bass.top, bass.bottom) >= 0.98 && endsAtStaff(x)) xs.push(x);
  }
  const groups = [];
  for (const x of xs) {
    const last = groups.at(-1);
    if (last && x - last.x1 <= sp * 3.2) last.x1 = x; // 이중 마디선은 하나로
    else groups.push({ x0: x, x1: x });
  }
  // 맨 왼쪽 연결선·박자표 구간은 제외하고, 양옆이 비어 있는 것만 마디선으로 인정
  const side = Math.max(2, Math.round(sp * 0.45));
  // 박자표 숫자(4/4 등)가 마디선처럼 보이는 건 줄 맨 앞 부분뿐이라, 거기서만 양옆을 확인한다.
  // (그 뒤에서는 아르페지오 물결·임시표가 마디선에 바싹 붙어 있어도 마디선으로 인정)
  const bars = groups.filter(
    (g) =>
      g.x0 > treble.x0 + sp * 5 &&
      (g.x0 > treble.x0 + sp * 17 ||
        (g.x0 > treble.x0 + sp * 10 &&
          sideInk(page, g.x0 - side, [treble, bass]) < 0.2 &&
          sideInk(page, Math.min(page.width - 1, g.x1 + side), [treble, bass]) < 0.2)),
  );
  const last = bars.at(-1);
  if (!last || treble.x1 - last.x1 > sp * 4) bars.push({ x0: treble.x1, x1: treble.x1 });
  return bars;
}

/** @returns {{systems: Array, measures: Array}} */
export function detectLayout(page) {
  const staves = findStaves(page);
  const systems = [];
  for (let i = 0; i + 1 < staves.length; i += 2) {
    systems.push({ treble: staves[i], bass: staves[i + 1], spacing: (staves[i].spacing + staves[i + 1].spacing) / 2 });
  }
  const measures = [];
  systems.forEach((system, s) => {
    const { treble, bass, spacing } = system;
    const prev = systems[s - 1], next = systems[s + 1];
    system.bandTop = prev ? Math.round((prev.bass.bottom + treble.top) / 2) : 0;
    system.bandBottom = next ? Math.round((bass.bottom + next.treble.top) / 2) : page.height - 1;
    system.x0 = Math.min(treble.x0, bass.x0);
    system.x1 = Math.max(treble.x1, bass.x1);

    let start = system.x0;
    findBarlines(page, treble, bass).forEach((bar, k) => {
      measures.push({
        id: measures.length + 1,
        system: s,
        first: k === 0,
        x0: k === 0 ? start : start + Math.max(1, spacing * 0.15),
        x1: bar.x0 - Math.max(1, spacing * 0.15),
      });
      start = bar.x1;
    });
  });
  return { staveCount: staves.length, systems, measures };
}

/** 첫 마디에서 음자리표·조표·박자표 뒤의 음표 시작 위치를 찾는다. */
export function contentStart(page, system, measure, keyFifths, hasTimeSignature) {
  if (!measure.first) return measure.x0;
  const sp = system.spacing;
  const expected = system.x0 + sp * (4.4 + Math.abs(keyFifths) * 1.05 + (hasTimeSignature ? 2.8 : 0));
  const { treble, bass } = system;
  const isLine = (staff, y) => staff.lines.some((l) => Math.abs(y - l) <= staff.thickness / 2 + 0.6);
  const blank = (x) =>
    [treble, bass].every((staff) => {
      for (let y = Math.round(staff.top); y <= staff.bottom; y++) {
        if (!isLine(staff, y) && page.dark[y * page.width + x]) return false;
      }
      return true;
    });
  // 예상 위치 부근부터 처음 나오는 충분한 빈틈 = 박자표(조표)와 첫 음표 사이
  const minGap = sp * 0.5;
  let start = null;
  const from = Math.round(expected - sp * 0.6), to = Math.round(Math.min(expected + sp * 3, measure.x1));
  for (let x = from; x <= to; x++) {
    if (!blank(x)) start = null;
    else {
      start ??= x;
      if (x - start >= minGap) return start + minGap * 0.6;
    }
  }
  return Math.min(expected, measure.x1 - sp * 2);
}

/** 마디 안의 검은 음표머리 x 위치들 (원본 박자 위치에 새 음표를 맞추기 위함) */
export function noteColumns(page, system, x0, x1) {
  const sp = system.spacing;
  const w = Math.max(3, Math.round(sp * 0.75)), h = Math.max(3, Math.round(sp * 0.65));
  const hits = [];
  for (const staff of [system.treble, system.bass]) {
    const top = Math.round(staff.top - sp * 3), bottom = Math.round(staff.bottom + sp * 3);
    for (let x = Math.round(x0); x + w <= x1; x++) {
      for (let y = Math.max(0, top); y + h <= Math.min(page.height, bottom); y++) {
        let count = 0;
        for (let dy = 0; dy < h; dy++) {
          for (let dx = 0; dx < w; dx++) count += page.dark[(y + dy) * page.width + x + dx];
        }
        if (count >= w * h * 0.93) {
          hits.push(x + w / 2);
          break;
        }
      }
    }
  }
  hits.sort((a, b) => a - b);
  const clusters = [];
  for (const x of hits) {
    const last = clusters.at(-1);
    if (last && x - last.at(-1) <= sp * 0.9) last.push(x);
    else clusters.push([x]);
  }
  return clusters.map((c) => (c[0] + c.at(-1)) / 2);
}

/** 박자 위치(4분음표 단위) → x 좌표 변환 함수 */
export function beatMapper(page, system, start, end, length, onsets) {
  const sp = system.spacing;
  const columns = noteColumns(page, system, start, end);
  const beats = [...new Set(onsets)].sort((a, b) => a - b);
  const first = start + sp * 1.4;
  let anchors;
  if (columns.length === beats.length && columns.length > 0) {
    anchors = beats.map((beat, i) => [beat, columns[i]]);
  } else {
    // 개수가 안 맞으면 첫 음표 위치를 기준으로 박자에 비례해 배치
    const x = columns.length && columns[0] - start < sp * 4 ? columns[0] : first;
    anchors = [[0, x]];
  }
  anchors.push([length, Math.max(end - sp * 0.3, anchors.at(-1)[1] + sp)]);
  return (beat) => {
    let i = 0;
    while (i < anchors.length - 2 && beat >= anchors[i + 1][0]) i++;
    const [b0, x0] = anchors[i], [b1, x1] = anchors[i + 1];
    return x0 + ((beat - b0) / (b1 - b0 || 1)) * (x1 - x0);
  };
}
