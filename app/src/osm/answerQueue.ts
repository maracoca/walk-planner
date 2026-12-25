import type { StreetAnswer, UploadResult } from '../api/types';

/** Where a queue keeps its answers on the phone. */
export interface AnswerStorage {
  read(): Promise<string | null>;
  /** null = nothing left to keep. */
  write(value: string | null): Promise<void>;
}

/** Most answers the server takes in one request (server/src/index.ts, MAX_ANSWERS). */
const MAX_PER_REQUEST = 50;

function parse(raw: string | null): StreetAnswer[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? (list as StreetAnswer[]) : [];
  } catch {
    return [];
  }
}

/**
 * One user's street answers that the server does not have yet. Every answer is saved on the phone as soon as it is
 * given and removed only once the server has it, so a walk without a connection, or the phone closing the app, loses
 * nothing. An answer sent twice (the app closed just before removing it) does no harm: the server never overwrites.
 */
export class AnswerQueue {
  private readonly storage: AnswerStorage;
  private readonly upload: (token: string, answers: StreetAnswer[]) => Promise<UploadResult>;
  private answers: StreetAnswer[] = [];
  private loading: Promise<void> | null = null;
  private sending: Promise<UploadResult | null> | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(storage: AnswerStorage, upload: (token: string, answers: StreetAnswer[]) => Promise<UploadResult>) {
    this.storage = storage;
    this.upload = upload;
  }

  /** Reads the answers saved earlier (once); resolves to how many wait. */
  async load(): Promise<number> {
    this.loading ??= this.storage
      .read()
      .catch(() => null)
      .then((raw) => {
        this.answers = [...parse(raw), ...this.answers];
      });
    await this.loading;
    return this.answers.length;
  }

  async add(answer: StreetAnswer): Promise<void> {
    await this.load();
    this.answers.push(answer);
    await this.save();
  }

  /**
   * Sends what waits; null when nothing does. Only one request runs at a time: a second call gets the same result.
   * When it fails, the answers stay and the error is passed on.
   */
  send(token: string): Promise<UploadResult | null> {
    this.sending ??= this.sendNow(token).finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  private async sendNow(token: string): Promise<UploadResult | null> {
    await this.load();
    const batch = this.answers.slice(0, MAX_PER_REQUEST);
    if (batch.length === 0) return null;
    const result = await this.upload(token, batch);
    this.answers = this.answers.filter((a) => !batch.includes(a));
    await this.save();
    return result;
  }

  /** One write after another, each with the newest list. */
  private save(): Promise<void> {
    this.saving = this.saving.then(() =>
      // A failed write leaves the answers in memory, as before they were saved at all.
      this.storage.write(this.answers.length ? JSON.stringify(this.answers) : null).catch(() => {}),
    );
    return this.saving;
  }
}
