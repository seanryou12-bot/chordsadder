// PDF 쪽을 이미지(캔버스)로 변환합니다. 파일은 브라우저 안에서만 처리됩니다.
const base = new URL("./vendor/pdfjs/", import.meta.url).href;
const TARGET_WIDTH = 2000; // 음표가 또렷하게 보이는 해상도
const MAX_PIXELS = 12_000_000;

let library;
async function pdfjs() {
  library ??= await import("./vendor/pdfjs/pdf.min.mjs");
  library.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  return library;
}

export async function openPdf(file) {
  const { getDocument } = await pdfjs();
  return getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: base + "cmaps/",
    standardFontDataUrl: base + "standard_fonts/",
    wasmUrl: base + "wasm/",
    isEvalSupported: false,
  }).promise;
}

export async function renderPdfPage(pdf, index) {
  const page = await pdf.getPage(index + 1);
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(TARGET_WIDTH / size.width, Math.sqrt(MAX_PIXELS / (size.width * size.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: "#fff" }).promise;
  return canvas;
}
