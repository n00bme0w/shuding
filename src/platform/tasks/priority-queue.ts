type Consumer<T> = { resolve(value: T): void; reject(error: unknown): void; release(): void };
type Job<T> = { key: string; order: number; priority: number; controller: AbortController; run(signal: AbortSignal): Promise<T>; consumers: Set<Consumer<T>> };
const cancelled = () => Object.assign(new Error('任务已取消'), { name: 'AbortError' });

/** Cancelling one consumer cannot cancel work another consumer still needs. */
export class PriorityTaskQueue {
  private jobs = new Map<string, Job<unknown>>();
  private pending: Job<unknown>[] = [];
  private running: Job<unknown> | undefined;
  private serial = 0;
  private closed = false;
  schedule<T>(key: string, run: (signal: AbortSignal) => Promise<T>, priority = 0, signal?: AbortSignal): Promise<T> {
    if (this.closed || signal?.aborted) return Promise.reject(cancelled());
    let job = this.jobs.get(key) as Job<T> | undefined;
    if (job?.controller.signal.aborted) job = undefined;
    if (!job) {
      job = { key, run, priority, order: ++this.serial, controller: new AbortController(), consumers: new Set() };
      this.jobs.set(key, job as Job<unknown>); this.pending.push(job as Job<unknown>);
    }
    job.priority = Math.min(job.priority, priority);
    const captured = job;
    const promise = new Promise<T>((resolve, reject) => {
      const abort = () => { captured.consumers.delete(consumer); consumer.release(); reject(cancelled()); if (!captured.consumers.size) captured.controller.abort(); };
      const consumer: Consumer<T> = { resolve, reject, release: () => signal?.removeEventListener('abort', abort) };
      captured.consumers.add(consumer); signal?.addEventListener('abort', abort, { once: true });
    });
    queueMicrotask(() => this.drain());
    return promise;
  }
  private drain() {
    if (this.running || this.closed) return;
    this.pending.sort((a, b) => a.priority - b.priority || a.order - b.order);
    const job = this.pending.shift(); if (!job) return;
    if (job.controller.signal.aborted || !job.consumers.size) { if (this.jobs.get(job.key) === job) this.jobs.delete(job.key); this.drain(); return; }
    this.running = job;
    void Promise.resolve().then(() => job.run(job.controller.signal)).then(
      value => { if (job.controller.signal.aborted) throw cancelled(); for (const consumer of job.consumers) consumer.resolve(value); },
      error => { for (const consumer of job.consumers) consumer.reject(error); }
    ).catch(error => { for (const consumer of job.consumers) consumer.reject(error); }).finally(() => {
      for (const consumer of job.consumers) consumer.release(); job.consumers.clear();
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key); this.running = undefined; this.drain();
    });
  }
  dispose() {
    this.closed = true;
    for (const job of this.jobs.values()) { job.controller.abort(); for (const consumer of job.consumers) { consumer.release(); consumer.reject(cancelled()); } job.consumers.clear(); }
    this.jobs.clear(); this.pending = [];
  }
}
