import { prepare, detectLayout, deskew } from "./detect.js";
import { renderScore } from "./render.js";
import { openPdf, renderPdfPage } from "./pdf.js";
import { recognize } from "./recognize.js";
import { arrange } from "./arrange.js";
import { analyze, transform, setApiKey, errorMessage, UserError } from "./ai.js";

const $ = (id) => document.getElementById(id);
$("loadError").remove();

let doc = null; // 넣은 파일: { name, pdf, count, index, states }
let state = null; // 지금 보고 있는 쪽
let busy = false;

const newState = (page, layout) => ({
  page,
  layout,
  images: null, // AI에게 보낼 시스템별 이미지
  analysis: null, // 판독 결과
  byAi: false, // 판독을 AI가 했는지
  keyFifths: null, // 사용자가 고른 조표 (null = 자동)
  time: null, // 사용자가 고른 박자
  replaced: new Map(), // 변환된 마디
  view: "chords", // 편집본에 보여줄 것
  outputs: {}, // 렌더 결과 캔버스
  log: [], // AI 요청 기록
});

// ------------------------------------------------------------ 이미지 넣기

const CAPTURE_TIP = "악보를 화면 캡처(Win+Shift+S)한 뒤 Ctrl+V로 붙여 넣어 주세요.";

/** 그림(비트맵·캔버스)에서 오선을 찾아 한 쪽의 작업 상태를 만든다. */
function analyzeImage(source) {
  const { image } = deskew(source); // 기울어진 스캔은 먼저 바로잡음
  let page = prepare(image);
  let layout = detectLayout(page);
  // 너무 작은 이미지는 확대해서 새 음표가 또렷하게 그려지도록 함
  const spacing = layout.systems[0]?.spacing ?? 0;
  if (spacing < 11 && image.width < 2400) {
    const scaled = prepare(image, spacing ? Math.min(3, Math.ceil(14 / spacing)) : 2);
    const scaledLayout = detectLayout(scaled);
    if (scaledLayout.systems.length >= layout.systems.length) [page, layout] = [scaled, scaledLayout];
  }
  return newState(page, layout);
}

async function load(file) {
  if (busy) return setStatus("작업 중입니다. 끝난 뒤에 새 악보를 넣어 주세요.", true);
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  busy = true;
  setStatus(isPdf ? "PDF 여는 중…" : "");
  try {
    const name = file.name.replace(/\.[^.]+$/, "") || "악보";
    let next;
    if (isPdf) {
      const pdf = await openPdf(file);
      next = { name, pdf, count: pdf.numPages, index: 0, states: [] };
    } else {
      const bitmap = await createImageBitmap(file);
      next = { name: "악보", pdf: null, count: 1, index: 0, states: [analyzeImage(bitmap)] };
    }
    await showPage(0, next);
  } catch (error) {
    console.error(error);
    if (error.name === "PasswordException") setStatus("암호가 걸린 PDF는 열 수 없어요. 암호를 해제한 뒤 넣어 주세요.", true);
    else if (isPdf) setStatus(`PDF를 읽지 못했습니다. ${CAPTURE_TIP}`, true);
    else setStatus(`이 파일은 이미지로 읽을 수 없어요. ${CAPTURE_TIP}`, true);
  } finally {
    busy = false;
    update();
  }
}

/** target 문서의 index쪽을 화면에 연다. (처음 여는 쪽은 PDF에서 그림) */
async function showPage(index, target = doc) {
  if (!target.states[index]) {
    setStatus(`${index + 1}쪽 불러오는 중…`);
    target.states[index] = analyzeImage(await renderPdfPage(target.pdf, index));
  }
  if (doc && doc !== target) doc.pdf?.loadingTask.destroy();
  doc = target;
  doc.index = index;
  state = doc.states[index];

  $("drop").hidden = true;
  $("workspace").hidden = false;
  $("pager").hidden = doc.count < 2;
  $("pageLabel").textContent = `${index + 1} / ${doc.count}쪽`;
  $("log").replaceChildren(...state.log);
  if (state.analysis) buildChordEditor();
  else $("editor").hidden = true;
  syncSelects();

  const { layout } = state;
  if (!layout.systems.length) {
    setStatus("오선(큰보표)을 찾지 못했습니다. 기울어지지 않은 선명한 피아노 악보를 넣어 주세요.", true);
  } else if (layout.staveCount % 2) {
    setStatus("오선 수가 홀수입니다. 두 줄(오른손·왼손)이 모두 보이도록 잘라 주세요.", true);
  } else setStatus(state.analysis ? "" : `악보를 불러왔어요 (${layout.measures.length}마디).`);
}

async function turnPage(step) {
  const index = doc.index + step;
  if (busy || index < 0 || index >= doc.count) return;
  busy = true;
  update();
  try {
    await showPage(index);
  } catch (error) {
    console.error(error);
    setStatus(`${index + 1}쪽을 열지 못했습니다.`, true);
  } finally {
    busy = false;
    update();
  }
}
$("prevPage").addEventListener("click", () => turnPage(-1));
$("nextPage").addEventListener("click", () => turnPage(1));

/** 붙여넣기·끌어놓기 데이터에서 파일 꺼내기 */
function fileFrom(data) {
  const files = [...data.files];
  for (const item of data.items) {
    if (item.kind === "file" && !files.length) files.push(item.getAsFile());
  }
  return files.find((f) => f?.type.startsWith("image/")) ?? files[0];
}

document.addEventListener("paste", (e) => {
  const file = fileFrom(e.clipboardData);
  if (file) {
    e.preventDefault();
    load(file);
  } else if (!e.target.closest?.("input, textarea")) {
    setStatus(`클립보드에 이미지가 없어요. ${CAPTURE_TIP}`, true);
  }
});
document.addEventListener("dragover", (e) => {
  e.preventDefault();
  $("drop").classList.add("over");
});
document.addEventListener("dragleave", () => $("drop").classList.remove("over"));
document.addEventListener("drop", (e) => {
  e.preventDefault();
  $("drop").classList.remove("over");
  const file = fileFrom(e.dataTransfer);
  if (file) load(file);
  else setStatus("다른 웹페이지의 이미지는 끌어올 수 없어요. 이미지를 우클릭해 '이미지 복사' 후 Ctrl+V 하세요.", true);
});
$("drop").addEventListener("click", () => $("file").click());
$("drop").addEventListener("keydown", (e) => e.key === "Enter" && $("file").click());
$("file").addEventListener("change", (e) => {
  if (e.target.files[0]) load(e.target.files[0]);
  e.target.value = "";
});
$("newBtn").addEventListener("click", () => {
  if (busy) return;
  doc.pdf?.loadingTask.destroy();
  doc = state = null;
  setStatus("");
  $("workspace").hidden = true;
  $("drop").hidden = false;
});

// ------------------------------------------------------------ AI 호출

/** 시스템별로 잘라 마디 번호를 표시한 이미지 (판독 정확도를 위해 확대) */
function systemImages({ page, layout }) {
  return layout.systems.map((system, s) => {
    const sp = system.spacing;
    const top = Math.max(0, Math.round(Math.max(system.bandTop - sp, system.treble.top - sp * 8)));
    const bottom = Math.min(page.height, Math.round(Math.min(system.bandBottom + sp, system.bass.bottom + sp * 8)));
    const height = bottom - top;
    const header = Math.round(sp * 2.5);
    const scale = Math.min(22 / sp, 2400 / page.width, 2400 / (height + header));

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(page.width * scale);
    canvas.height = Math.round((height + header) * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(page.canvas, 0, top, page.width, height, 0, header, page.width, height);
    ctx.fillStyle = "#d00";
    ctx.font = `bold ${Math.round(sp * 1.8)}px sans-serif`;
    for (const m of layout.measures.filter((m) => m.system === s)) {
      ctx.fillText(String(m.id), m.x0 + sp * 0.5, header - sp * 0.4);
      ctx.fillRect(m.x0, 0, Math.max(1, sp * 0.15), header);
    }
    return canvas.toDataURL("image/png").split(",")[1];
  });
}

/** AI 호출 중 경과 시간을 보여준다. */
async function withProgress(label, call) {
  const started = Date.now();
  let stage = "AI가 생각하는 중";
  const tick = () => setStatus(`${label} · ${stage} (${Math.round((Date.now() - started) / 1000)}초)`);
  tick();
  const timer = setInterval(tick, 1000);
  try {
    return await call(() => (stage = "결과 작성 중"));
  } finally {
    clearInterval(timer);
  }
}

// ------------------------------------------------------------ API 키

const KEY_STORE = "chordsadder.apiKey";

function applyKey() {
  const key = $("apiKey").value.trim();
  setApiKey(key);
  if (key && $("rememberKey").checked) localStorage.setItem(KEY_STORE, key);
  else localStorage.removeItem(KEY_STORE);
}

const savedKey = localStorage.getItem(KEY_STORE);
if (savedKey) {
  $("apiKey").value = savedKey;
  $("rememberKey").checked = true;
  setApiKey(savedKey);
}
$("apiKey").addEventListener("input", applyKey);
$("rememberKey").addEventListener("change", applyKey);

// ------------------------------------------------------------ 조표·박자

const KEY_NAMES = ["C♭", "G♭", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E", "B", "F♯", "C♯"];
const keyLabel = (fifths) =>
  `${KEY_NAMES[fifths + 7]}장조 (${fifths === 0 ? "없음" : (fifths > 0 ? "♯" : "♭") + Math.abs(fifths)})`;

for (const [value, label] of [["", "자동"], ...KEY_NAMES.map((_, i) => [String(i - 7), keyLabel(i - 7)])]) {
  $("key").add(new Option(label, value));
}
for (const value of ["", "4/4", "3/4", "2/4", "2/2", "6/8", "3/8", "9/8", "12/8"]) {
  $("time").add(new Option(value || "자동", value));
}

function syncSelects() {
  $("key").value = state.keyFifths ?? "";
  $("time").value = state.time ?? "";
  const { analysis } = state;
  $("key").options[0].text = analysis ? `자동: ${keyLabel(analysis.keyFifths)}` : "자동";
  $("time").options[0].text = analysis ? `자동: ${analysis.timeNum}/${analysis.timeDen}` : "자동";
}

for (const id of ["key", "time"]) {
  $(id).addEventListener("change", () => {
    if (!state || busy) return;
    state.keyFifths = $("key").value === "" ? null : Number($("key").value);
    state.time = $("time").value || null;
    if (!state.analysis) return;
    // 바뀐 설정으로 다시 읽기
    const converted = state.replaced.size > 0;
    readLocally();
    if (converted) state.replaced = arrange(state.analysis, $("style").value);
    update();
  });
}

// ------------------------------------------------------------ 키 없이 판독

function readLocally() {
  state.analysis = recognize(state.page, state.layout, {
    keyFifths: state.keyFifths ?? undefined,
    time: state.time ?? undefined,
  });
  state.byAi = false;
  state.replaced = new Map();
  buildChordEditor();
  syncSelects();
}

/** 확인이 필요한 마디 번호 (키 없이 읽었고 아직 고치지 않은 것) */
const doubtful = () =>
  state?.analysis && !state.byAi ? state.analysis.measures.filter((m) => m.uncertain && !m.checked).map((m) => m.id) : [];

const chordCount = () => state.analysis.measures.filter((m) => m.chords.length).length;

async function ensureAiAnalysis() {
  if (state.analysis && state.byAi) return;
  const { layout } = state;
  state.images ??= systemImages(state);
  const analysis = await withProgress("악보 읽는 중", (onProgress) =>
    analyze({ images: state.images, measureCount: layout.measures.length }, onProgress),
  );
  state.analysis = analysis;
  state.byAi = true;
  state.replaced = new Map();
  buildChordEditor();
  syncSelects();
}

async function run(task) {
  if (busy || !state?.layout.systems.length) return;
  busy = true;
  update();
  try {
    await new Promise((resolve) => setTimeout(resolve, 30)); // 상태 문구가 먼저 보이도록
    const message = await task();
    setStatus(message ?? "");
  } catch (error) {
    console.error(error);
    setStatus(errorMessage(error), true);
    if (error instanceof UserError && !$("apiKey").value.trim()) $("apiKey").focus();
  } finally {
    busy = false;
    update();
  }
}

async function convert(instruction) {
  await ensureAiAnalysis();
  // 이미 변환한 결과가 있으면 그 위에서 수정
  const current = {
    ...state.analysis,
    measures: state.analysis.measures.map((m) => ({ ...m, ...state.replaced.get(m.id) })),
  };
  const result = await withProgress("왼손 편곡 중", (onProgress) =>
    transform({ images: state.images, analysis: current, instruction }, onProgress),
  );
  for (const m of result.measures) {
    state.replaced.set(m.id, { chords: m.chords, leftHand: m.leftHand });
  }
  if (result.measures.length) state.view = "converted";
  buildChordEditor();
  return result.message;
}

$("chordsBtn").addEventListener("click", () =>
  run(() => {
    setStatus("코드를 읽는 중…");
    if (!state.analysis) readLocally();
    state.view = "chords";
    if (!chordCount()) return "왼손 음표를 읽지 못했습니다. 더 크고 선명한 악보를 넣어 주세요.";
    const check = doubtful();
    return check.length
      ? `${chordCount()}개 마디에 코드를 넣었습니다. 주황색 ${check.length}개 마디(${check.join(", ")}번)는 특히 확인해 주세요. 나머지도 틀릴 수 있으니 원본과 한번 대조해 보세요.`
      : `${chordCount()}개 마디에 코드를 넣었습니다. 확신이 낮은 마디는 없지만, 틀린 곳이 있으면 '코드 직접 고치기'에서 바꿀 수 있어요.`;
  }),
);

$("aiChordsBtn").addEventListener("click", () =>
  run(async () => {
    await ensureAiAnalysis();
    state.view = "chords";
    return "AI가 코드를 다시 읽었습니다. 이 결과도 틀릴 수 있으니 원본과 대조해 주세요.";
  }),
);

$("simplifyBtn").addEventListener("click", () =>
  run(() => {
    setStatus("왼손을 바꾸는 중…");
    if (!state.analysis) readLocally();
    state.replaced = arrange(state.analysis, $("style").value);
    state.view = "converted";
    return state.replaced.size
      ? `${state.replaced.size}개 마디의 왼손을 바꿨습니다. 코드를 고치면 반주도 다시 만들어집니다.`
      : "바꿀 수 있는 마디를 찾지 못했습니다.";
  }),
);

$("askBtn").addEventListener("click", () => {
  const instruction = $("prompt").value.trim();
  if (!instruction) return $("prompt").focus();
  run(async () => {
    const message = await convert(instruction);
    const item = document.createElement("li");
    const request = document.createElement("b");
    request.textContent = instruction;
    item.append(request, message);
    state.log.unshift(item);
    $("log").prepend(item);
    $("prompt").value = "";
    return message;
  });
});

// ------------------------------------------------------------ 화면

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").hidden = !text;
  $("status").classList.toggle("error", isError);
}

function buildChordEditor() {
  $("editor").hidden = false;
  $("chordInputs").replaceChildren(
    ...state.analysis.measures.map((measure) => {
      const row = document.createElement("label");
      row.className = "chord-row" + (!state.byAi && measure.uncertain ? " doubt" : "");
      const input = document.createElement("input");
      input.type = "text";
      const chords = () => state.replaced.get(measure.id)?.chords ?? measure.chords;
      input.value = chords().map((c) => c.symbol).join(" ");
      input.addEventListener("change", () => {
        const old = chords();
        const symbols = input.value.trim().split(/\s+/).filter(Boolean);
        const next = symbols.map((symbol, i) =>
          old.length === symbols.length
            ? { ...old[i], symbol }
            : { symbol, beat: (measure.length * i) / symbols.length },
        );
        measure.chords = next;
        measure.checked = true;
        row.classList.remove("doubt");
        const converted = state.replaced.get(measure.id);
        if (converted && state.byAi) converted.chords = next;
        else if (state.replaced.size) state.replaced = arrange(state.analysis, $("style").value);
        update();
      });
      row.append(String(measure.id), input);
      return row;
    }),
  );
}

function update() {
  if (!state) return;
  const { page, layout, analysis, replaced } = state;
  state.outputs = {};
  state.offsets = {}; // 위쪽에 추가된 여백
  if (analysis) {
    const chordPosition = $("position").value;
    const chords = renderScore(page, layout, analysis, { chordPosition });
    state.outputs.chords = chords.canvas;
    state.offsets.chords = chords.top;
    if (replaced.size) {
      const converted = renderScore(page, layout, analysis, {
        replaced,
        chordPosition,
        showChords: $("showChords").checked,
      });
      state.outputs.converted = converted.canvas;
      state.offsets.converted = converted.top;
      if (converted.failed.length && !busy) {
        setStatus(`${converted.failed.join(", ")}번 마디는 그리지 못해 원본을 유지했습니다.`, true);
      }
    }
  }
  if (!state.outputs[state.view]) state.view = state.outputs.chords ? "chords" : "converted";
  draw();

  $("prevPage").disabled = busy || doc.index === 0;
  $("nextPage").disabled = busy || doc.index === doc.count - 1;
  const ready = !busy && layout.systems.length > 0;
  for (const id of ["chordsBtn", "simplifyBtn", "askBtn", "aiChordsBtn", "key", "time"]) $(id).disabled = !ready;
  $("saveBtn").disabled = busy || !state.outputs[state.view];
  for (const tab of document.querySelectorAll(".tab")) {
    tab.disabled = !state.outputs[tab.dataset.view];
    tab.classList.toggle("active", !tab.disabled && tab.dataset.view === state.view);
  }
}

function paint(canvas, source) {
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0);
  return ctx;
}

function draw() {
  const ctx = paint($("originalView"), state.page.canvas);
  const result = state.outputs[state.view];
  $("resultView").hidden = !result;
  $("placeholder").hidden = Boolean(result);
  if (result) {
    const rctx = paint($("resultView"), result);
    // 확신이 낮은 마디는 화면에서만 주황색으로 표시 (저장되는 PNG에는 들어가지 않음)
    for (const id of doubtful()) {
      const m = state.layout.measures.find((m) => m.id === id);
      const { treble, bass, spacing } = state.layout.systems[m.system];
      const top = state.offsets[state.view] ?? 0;
      rctx.fillStyle = "rgba(245, 158, 11, .14)";
      rctx.strokeStyle = "rgba(217, 119, 6, .9)";
      rctx.lineWidth = Math.max(2, spacing * 0.15);
      rctx.fillRect(m.x0, treble.top + top - spacing, m.x1 - m.x0, bass.bottom - treble.top + spacing * 2);
      rctx.strokeRect(m.x0, treble.top + top - spacing, m.x1 - m.x0, bass.bottom - treble.top + spacing * 2);
    }
  }

  if (!$("showMeasures").checked) return;
  // 확인용 표시 — 저장하는 PNG에는 포함되지 않음
  for (const m of state.layout.measures) {
    const { treble, bass, spacing } = state.layout.systems[m.system];
    ctx.strokeStyle = ctx.fillStyle = "rgba(220, 38, 38, .8)";
    ctx.strokeRect(m.x0, treble.top, m.x1 - m.x0, bass.bottom - treble.top);
    ctx.font = `bold ${Math.round(spacing * 1.6)}px sans-serif`;
    ctx.fillText(String(m.id), m.x0 + spacing * 0.3, treble.top - spacing * 0.3);
  }
}

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => {
    state.view = tab.dataset.view;
    update();
  });
}
for (const id of ["position", "showChords", "showMeasures"]) $(id).addEventListener("change", update);

$("saveBtn").addEventListener("click", () => {
  const names = { chords: "코드", converted: "왼손변환" };
  state.outputs[state.view].toBlob((blob) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    const page = doc.count > 1 ? `_${doc.index + 1}쪽` : "";
    link.download = `${doc.name}${page}_${names[state.view]}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }, "image/png");
});
