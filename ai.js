// Claude API 호출: 악보 판독(analyze)과 왼손 편곡(transform)
// 서버 없이 브라우저에서 사용자의 API 키로 Anthropic에 직접 요청합니다.
import Anthropic from "./vendor/anthropic.js";

const MODEL = "claude-opus-5-5";

let client;
export function setApiKey(apiKey) {
  client = apiKey ? new Anthropic({ apiKey, dangerouslyAllowBrowser: true }) : null;
}
const getClient = () => {
  if (!client) throw new UserError("먼저 왼쪽에 Claude API 키를 입력해 주세요.");
  return client;
};

export function errorMessage(error) {
  if (error instanceof UserError) return error.message;
  if (error instanceof Anthropic.AuthenticationError) return "API 키가 올바르지 않습니다. 다시 확인해 주세요.";
  if (error instanceof Anthropic.RateLimitError) return "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.";
  if (error instanceof Anthropic.APIConnectionError) return "AI 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.";
  if (error instanceof Anthropic.APIError) return `AI 오류 (${error.status}): ${error.message}`;
  return `처리 중 오류가 발생했습니다: ${error.message}`;
}

// ---------------------------------------------------------------- JSON 스키마

const obj = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const arr = (items) => ({ type: "array", items });
const str = { type: "string" };
const int = { type: "integer" };
const num = { type: "number" };
const bool = { type: "boolean" };

const chordSchema = obj({ symbol: str, beat: num });
const eventSchema = obj({
  pitches: arr(str),
  duration: { type: "string", enum: ["w", "h", "q", "8", "16", "32"] },
  dots: { type: "integer", enum: [0, 1, 2] },
  triplet: bool,
  tie: bool,
});

const analysisSchema = obj({
  keyFifths: int,
  timeNum: int,
  timeDen: int,
  timeSignatureVisible: bool,
  measures: arr(
    obj({
      id: int,
      clef: { type: "string", enum: ["bass", "treble"] },
      length: num,
      chords: arr(chordSchema),
      onsets: arr(num),
      leftHand: arr(eventSchema),
    }),
  ),
});

const transformSchema = obj({
  message: str,
  measures: arr(obj({ id: int, chords: arr(chordSchema), leftHand: arr(eventSchema) })),
});

// ---------------------------------------------------------------- 프롬프트

const NOTATION = `Notation used in the data:
- beat / length / onsets are measured in quarter notes from the start of the measure (first beat = 0).
- Pitches use scientific pitch notation (middle C = C4) and spell the sounding pitch including the key signature, e.g. "F#3", "Bb2", "C3". An empty pitches array is a rest.
- leftHand is one rhythmic voice in time order; notes struck together go in one event. Its durations add up to exactly the measure's length.
- triplet=true marks a note of a 3-in-the-time-of-2 group; list the three (or equivalent) events consecutively.
- tie=true ties this event to the next one.
- Chord symbols use standard lead-sheet spelling: C, Cm, C7, Cmaj7, Cm7, Cdim, Cdim7, Cm7b5, Caug, Csus4, C6, Cadd9, slash chords like C/E. Use # and b for accidentals.`;

const ANALYZE_SYSTEM = `You are an expert pianist and music engraver reading a piano score from images.
Each image is one grand-staff system (right hand above, left hand below). Red numbers above the system mark measure ids and the thin red ticks mark where each measure starts; they were added by software and are not part of the music.

Return one entry for every numbered measure, in id order.

${NOTATION}

How to fill each field:
- keyFifths: key signature as number of sharps (positive) or flats (negative).
- timeNum / timeDen: time signature (use the prevailing one; infer it from the rhythm if none is printed).
- timeSignatureVisible: whether a time signature is printed at the start of the first system.
- clef: the clef in effect on the lower staff in that measure.
- length: the real duration of the measure in quarter notes (shorter for a pickup measure).
- chords: the harmony as played by the LEFT hand, naming the exact quality (minor, seventh, diminished, augmented, suspended, inversion as a slash chord). When the left hand is broken or arpeggiated, combine its notes into the chord. If the left hand alone is incomplete (single note or octave), use the right hand to decide the quality. Give one chord per harmony change, at the beat where it starts. A measure of only rests gets no chord.
- onsets: every distinct beat position at which any note or rest is struck in either staff, ascending.
- leftHand: what the lower staff currently plays.

Read each note's line or space carefully and apply the clef, key signature and accidentals.`;

const TRANSFORM_SYSTEM = `You are an expert piano arranger. You rewrite the left-hand part of a piano piece as the user asks, mainly to turn a complicated accompaniment into a simpler, natural, playable one that follows the chords.

You receive the score images (for context) and the current data for every measure.

${NOTATION}

Rules:
- Return only the measures you change. For each, give the full chord list and the full new leftHand.
- Unless the user asks to change the harmony, keep the chords as they are.
- Each new leftHand fills exactly the measure's length.
- Keep the part comfortable for one hand (within about a tenth at any moment), in a low register that stays below the right hand, with smooth voice leading across measures, and keep a consistent pattern so it sounds like one accompaniment. Respect the time signature's pulse and close naturally at the end of the piece.
- Only the left hand and chord symbols can be edited. If the request needs anything else (right hand, key, tempo), do what you can and say what you could not do.
- message: one or two sentences in Korean telling the user what you changed.`;

// ---------------------------------------------------------------- 호출

async function callClaude({ system, messages, schema, onProgress }) {
  const stream = getClient().beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: { type: "json_schema", schema } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages,
  });
  stream.on("text", () => onProgress?.());
  const message = await stream.finalMessage();

  if (message.stop_reason === "refusal") {
    throw new UserError("AI가 이 요청을 처리할 수 없다고 응답했습니다.");
  }
  if (message.stop_reason === "max_tokens") {
    throw new UserError("악보가 너무 길어 응답이 잘렸습니다. 악보를 나눠서 붙여 넣어 주세요.");
  }
  const text = message.content.findLast((b) => b.type === "text")?.text;
  if (!text) throw new UserError("AI 응답이 비어 있습니다. 다시 시도해 주세요.");
  return { data: JSON.parse(text), content: message.content };
}

export class UserError extends Error {}

const imageBlocks = (images) =>
  images.flatMap((data, i) => [
    { type: "text", text: `System ${i + 1}:` },
    { type: "image", source: { type: "base64", media_type: "image/png", data } },
  ]);

export async function analyze({ images, measureCount }, onProgress) {
  const { data } = await callClaude({
    system: ANALYZE_SYSTEM,
    schema: analysisSchema,
    onProgress,
    messages: [
      {
        role: "user",
        content: [
          ...imageBlocks(images),
          { type: "text", text: `The score has ${measureCount} numbered measures (ids 1 to ${measureCount}).` },
        ],
      },
    ],
  });
  return data;
}

/** 길이가 마디와 맞지 않는 마디 목록 */
export function badMeasures(result, analysis) {
  const lengths = new Map(analysis.measures.map((m) => [m.id, m.length]));
  const base = { w: 4, h: 2, q: 1, 8: 0.5, 16: 0.25, 32: 0.125 };
  return result.measures.flatMap((m) => {
    const sum = m.leftHand.reduce(
      (s, e) => s + base[e.duration] * (2 - 0.5 ** e.dots) * (e.triplet ? 2 / 3 : 1),
      0,
    );
    const expected = lengths.get(m.id);
    const pitchesOk = m.leftHand.every((e) => e.pitches.every((p) => /^[A-G](bb|##|b|#)?[0-8]$/.test(p)));
    if (expected !== undefined && Math.abs(sum - expected) < 0.02 && pitchesOk) return [];
    return [{ id: m.id, expected, got: Math.round(sum * 1000) / 1000, pitchesOk }];
  });
}

export async function transform({ images, analysis, instruction }, onProgress) {
  const messages = [
    {
      role: "user",
      content: [
        ...imageBlocks(images),
        { type: "text", text: `Current data:\n${JSON.stringify(analysis)}\n\nUser request:\n${instruction}` },
      ],
    },
  ];
  const call = () =>
    callClaude({ system: TRANSFORM_SYSTEM, schema: transformSchema, messages, onProgress });

  let { data, content } = await call();
  const bad = badMeasures(data, analysis);
  if (bad.length) {
    // 박자가 틀린 마디만 한 번 고쳐 달라고 요청
    messages.push(
      { role: "assistant", content },
      {
        role: "user",
        content: `These measures are invalid (expected vs. actual length in quarter notes, or unreadable pitch names): ${JSON.stringify(bad)}. Send the complete answer again with them fixed.`,
      },
    );
    ({ data } = await call());
    const stillBad = new Set(badMeasures(data, analysis).map((b) => b.id));
    if (stillBad.size) {
      data.measures = data.measures.filter((m) => !stillBad.has(m.id));
      data.message += ` (박자가 맞지 않는 ${[...stillBad].join(", ")}번 마디는 원본을 유지했습니다.)`;
    }
  }
  return data;
}
