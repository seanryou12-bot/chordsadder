import { prepare, detectLayout } from "./detect.js";
import { renderScore } from "./render.js";
import { analyze, transform, setApiKey, errorMessage, UserError } from "./ai.js";

const $ = (id) => document.getElementById(id);
$("loadError").remove();

let state = null; // 현재 악보
let busy = false;

const newState = (page, layout) => ({
  page,
  layout,
  images: null, // AI에게 보낼 시스템별 이미지
  analysis: null, // 판독 결과
  replaced: new Map(), // 변환된 마디
  view: "original",
  outputs: {}, // 렌더 결과 캔버스
});

// ------------------------------------------------------------ 이미지 넣기

const CAPTURE_TIP = "악보를 화면 캡처(Win+Shift+S)한 뒤 Ctrl+V로 붙여 넣어 주세요.";

async function load(file) {
  if (busy) return setStatus("AI가 작업 중입니다. 끝난 뒤에 새 악보를 넣어 주세요.", true);
  if (file.type === "application/pdf" || /.pdf$/i.test(file.name)) {
    return setStatus(`PDF는 바로 넣을 수 없어요. ${CAPTURE_TIP}`, true);
  }
  setStatus("");
  try {
    const bitmap = await createImageBitmap(file);
    let page = prepare(bitmap);
    let layout = detectLayout(page);
    // 너무 작은 이미지는 확대해서 새 음표가 또렷하게 그려지도록 함
    const spacing = layout.systems[0]?.spacing ?? 0;
    if (spacing < 11 && bitmap.width < 2400) {
      const scaled = prepare(bitmap, spacing ? Math.min(3, Math.ceil(14 / spacing)) : 2);
      const scaledLayout = detectLayout(scaled);
      if (scaledLayout.systems.length >= layout.systems.length) [page, layout] = [scaled, scaledLayout];
    }
    state = newState(page, layout);
    $("drop").hidden = true;
    $("workspace").hidden = false;
    $("log").replaceChildren();
    $("editor").hidden = true;
    if (!layout.systems.length) {
      setStatus("오선(큰보표)을 찾지 못했습니다. 기울어지지 않은 선명한 피아노 악보 이미지를 넣어 주세요.", true);
    } else if (layout.staveCount % 2) {
      setStatus("오선 수가 홀수입니다. 두 줄(오른손·왼손)이 모두 보이도록 잘라 주세요.", true);
    }
    update();
  } catch (error) {
    console.error(error);
    setStatus(`이 파일은 이미지로 읽을 수 없어요. ${CAPTURE_TIP}`, true);
  }
}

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
  state = null;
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

async function ensureAnalysis() {
  if (state.analysis) return;
  const { layout } = state;
  state.images ??= systemImages(state);
  const analysis = await withProgress("악보 읽는 중", (onProgress) =>
    analyze({ images: state.images, measureCount: layout.measures.length }, onProgress),
  );
  state.analysis = analysis;
  buildChordEditor();
}

async function run(task) {
  if (busy || !state?.layout.systems.length) return;
  busy = true;
  update();
  try {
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

async function convert(instruction, { fresh = false } = {}) {
  await ensureAnalysis();
  // 이미 변환한 결과가 있으면 그 위에서 수정
  const current = {
    ...state.analysis,
    measures: state.analysis.measures.map((m) => (fresh ? m : { ...m, ...state.replaced.get(m.id) })),
  };
  const result = await withProgress("왼손 편곡 중", (onProgress) =>
    transform({ images: state.images, analysis: current, instruction }, onProgress),
  );
  if (fresh) state.replaced.clear();
  for (const m of result.measures) {
    state.replaced.set(m.id, { chords: m.chords, leftHand: m.leftHand });
  }
  if (result.measures.length) state.view = "converted";
  buildChordEditor();
  return result.message;
}

$("chordsBtn").addEventListener("click", () =>
  run(async () => {
    await ensureAnalysis();
    state.view = "chords";
    const missing = state.layout.measures.length - state.analysis.measures.length;
    return missing > 0 ? `${missing}개 마디를 읽지 못했습니다.` : "코드를 표시했습니다. 틀린 코드는 왼쪽에서 직접 고칠 수 있어요.";
  }),
);

$("simplifyBtn").addEventListener("click", () =>
  run(() =>
    convert(
      `모든 마디의 복잡한 왼손을 원곡보다 단순하고 치기 쉽게 바꿔 주세요. 반주 모양: ${$("style").value}. 코드는 유지해 주세요.`,
      { fresh: true }, // 변환 버튼은 항상 원본에서 새로 변환
    ),
  ),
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
      row.className = "chord-row";
      const input = document.createElement("input");
      input.type = "text";
      const chords = () => state.replaced.get(measure.id)?.chords ?? measure.chords;
      input.value = chords().map((c) => c.symbol).join(" ");
      input.addEventListener("change", () => {
        const old = chords();
        const symbols = input.value.trim().split(/\s+/).filter(Boolean);
        const next = symbols.map((symbol, i) => ({
          symbol,
          beat: old.length === symbols.length ? old[i].beat : (measure.length * i) / symbols.length,
        }));
        measure.chords = next;
        const converted = state.replaced.get(measure.id);
        if (converted) converted.chords = next;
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
  state.outputs = { original: page.canvas };
  state.offsets = { original: 0 }; // 위쪽에 추가된 여백
  if (analysis) {
    const chordPosition = $("position").value;
    const chords = renderScore(page, layout, analysis, { chordPosition });
    state.outputs.chords = chords.canvas;
    state.offsets.chords = chords.top;
    if (replaced.size) {
      const { canvas, failed, top } = renderScore(page, layout, analysis, {
        replaced,
        chordPosition,
        showChords: $("showChords").checked,
      });
      state.outputs.converted = canvas;
      state.offsets.converted = top;
      if (failed.length && !busy) setStatus(`${failed.join(", ")}번 마디는 그리지 못해 원본을 유지했습니다.`, true);
    }
  }
  if (!state.outputs[state.view]) state.view = "original";
  draw();

  const ready = !busy && layout.systems.length > 0;
  for (const id of ["chordsBtn", "simplifyBtn", "askBtn"]) $(id).disabled = !ready;
  for (const tab of document.querySelectorAll(".tab")) {
    tab.disabled = !state.outputs[tab.dataset.view];
    tab.classList.toggle("active", tab.dataset.view === state.view);
  }
}

function draw() {
  const source = state.outputs[state.view];
  const view = $("view");
  view.width = source.width;
  view.height = source.height;
  const ctx = view.getContext("2d");
  ctx.drawImage(source, 0, 0);
  if (!$("showMeasures").checked) return;
  // 확인용 표시 — 저장하는 PNG에는 포함되지 않음
  const offset = state.offsets[state.view];
  for (const m of state.layout.measures) {
    const { treble, bass, spacing } = state.layout.systems[m.system];
    ctx.strokeStyle = ctx.fillStyle = "rgba(220, 38, 38, .8)";
    ctx.strokeRect(m.x0, treble.top + offset, m.x1 - m.x0, bass.bottom - treble.top);
    ctx.font = `bold ${Math.round(spacing * 1.6)}px sans-serif`;
    ctx.fillText(String(m.id), m.x0 + spacing * 0.3, treble.top + offset - spacing * 0.3);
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
  const names = { original: "원본", chords: "코드", converted: "왼손변환" };
  state.outputs[state.view].toBlob((blob) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `악보_${names[state.view]}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }, "image/png");
});
