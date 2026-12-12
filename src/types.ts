/** A slice of one document, small enough to embed and to quote back to the customer. */
export interface Chunk {
  /** "<file>#<index>", for example "menu.md#2". */
  id: string;
  /** Document file name relative to the docs folder, with forward slashes. */
  source: string;
  index: number;
  text: string;
}

/** A chunk found by vector search, with its cosine similarity to the question. */
export interface ScoredChunk extends Chunk {
  score: number;
}

/** What the web page and the command line show as the origin of an answer. */
export interface SourceRef {
  id: string;
  source: string;
  score: number;
}

export interface Answer {
  answer: string;
  sources: SourceRef[];
}
