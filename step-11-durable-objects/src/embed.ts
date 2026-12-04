/**
 * Embeddings: turning text into a list of numbers so that texts with a similar MEANING get similar numbers
 * (book lessons 19.13 and 19.14, field guide F4).
 *
 * This file has no Cloudflare imports on purpose: the Worker uses it with its `AI` binding, and the
 * `npm run embed` script (which runs in Node on your machine) uses the same functions with a REST call.
 *
 * Why the passages and the question must use the SAME model: each model draws its own "map of meaning".
 * A point from one map means nothing on another, so a question embedded by model B can only be compared
 * with passages embedded by model B. Change the model and every stored vector must be made again.
 */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
/** The length of a bge-m3 vector. The database column is vector(1024), so a vector of any other length is refused. */
export const DIMENSIONS = 1024;
/** Workers AI takes at most 100 texts in one call. */
export const MAX_BATCH = 100;

/** Embeds many texts at once. Returns one vector per text, in the same order. */
export type Embedder = (texts: string[]) => Promise<number[][]>;

/** The part of the Workers AI binding we use. (A tiny type, so tests and the script need no Cloudflare types.) */
export type AiLike = { run(model: string, input: unknown): Promise<unknown> };

/**
 * Fails loudly unless there is one vector per text and every vector has exactly 1,024 finite numbers.
 * A wrong size would be refused by Postgres anyway, but a clear message here says WHY (wrong model?).
 */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} vector(s) for ${expected} text(s).`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(
        `Vector ${i} has ${Array.isArray(v) ? v.length : "no"} numbers, expected ${DIMENSIONS}. ` +
          `Passages and questions must be embedded with the same model (${EMBEDDING_MODEL}).`,
      );
    }
  });
  return vectors as number[][];
}

/** The embedder behind the Worker's `AI` binding. */
export function workersAiEmbedder(ai: AiLike): Embedder {
  return async (texts) => {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const batch = texts.slice(i, i + MAX_BATCH);
      const out = (await ai.run(EMBEDDING_MODEL, { text: batch })) as { data?: unknown };
      vectors.push(...checkVectors(out.data, batch.length));
    }
    return vectors;
  };
}

// ---------------------------------------------------------------------------------------------------------
// The test embedder: deterministic, no network, no Cloudflare login. It is NOT a model of meaning: it turns
// each word into a fixed position (a hash), so two texts that share words get similar vectors. That is enough
// for unit tests and CI to prove the plumbing (tables, tenant isolation, citations, abstaining). How well the
// real model understands meaning is measured separately, with the real model (npm run eval:retrieval).
// ---------------------------------------------------------------------------------------------------------

const STOP_WORDS = new Set(
  ("a an and are as at be by can could do does for from give given have how i if in into is it its may me my of on or our so that the their them then there " +
    "these they this to up us we what when where which who will with would you your").split(" "),
);

/** Lowercase words without the little ones, with a trailing "s" cut off so "returns" matches "return". */
export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOP_WORDS.has(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
}

function hash(word: string): number {
  let h = 2166136261;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** One deterministic vector of length 1024, scaled to length 1 (so cosine similarity is a plain dot product). */
export function testEmbedding(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const word of words(text)) {
    const h = hash(word);
    v[h % DIMENSIONS]! += (h >>> 16) & 1 ? 1 : -1;
  }
  const length = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0));
  return length === 0 ? v : v.map((n) => n / length);
}

export const testEmbedder: Embedder = async (texts) => checkVectors(texts.map(testEmbedding), texts.length);

/** The text form pgvector reads: "[0.1,0.2,...]". Used with a `$1::vector` cast, so it is always a parameter, never SQL text. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** What the Worker needs to pick an embedder. EMBEDDER=test is set only in the test configuration, never on a deployed Worker. */
export type EmbedEnv = { AI?: AiLike; EMBEDDER?: string };

export function embedderFor(env: EmbedEnv): Embedder {
  if (env.EMBEDDER === "test") return testEmbedder;
  if (!env.AI) throw new Error("The AI binding is missing. Add \"ai\": { \"binding\": \"AI\" } to wrangler.jsonc.");
  return workersAiEmbedder(env.AI);
}

/** The similarity below which a search abstains. A number between 0 and 1, from the SEARCH_THRESHOLD setting. */
export function thresholdFor(env: { SEARCH_THRESHOLD?: string }): number {
  const n = Number(env.SEARCH_THRESHOLD);
  return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.5;
}
