import type { IrRequest } from '../audio/ir';
import type { RenderReply, RenderRequest } from './render.worker';
import type { AssetSpec } from './spec';

type Job = RenderRequest & { resolve: (d: Float32Array[]) => void; reject: (e: Error) => void };

/** 用一组 Worker 在后台合成全部素材；不占用主线程，也不需要 AudioContext */
export class AssetPool {
  readonly ready: Promise<void>;
  onProgress: (done: number, total: number) => void = () => {};
  private readonly buffers = new Map<string, AudioBuffer>();
  private workers: { w: Worker; job: Job | null }[];
  private readonly queue: Job[] = [];
  private nextId = 1;

  constructor(specs: AssetSpec[]) {
    const n = Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
    this.workers = Array.from({ length: n }, () => {
      const slot = {
        w: new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' }),
        job: null as Job | null,
      };
      slot.w.onmessage = (e: MessageEvent<RenderReply>) => {
        const job = slot.job;
        slot.job = null;
        if (job) {
          if ('error' in e.data) job.reject(new Error(e.data.error));
          else job.resolve(e.data.data);
        }
        this.pump();
      };
      // 线程出错（例如脚本加载失败）后可能不再回应，停用它，任务交给其余线程
      const retire = (message: string) => {
        slot.w.terminate();
        this.workers = this.workers.filter((s) => s !== slot);
        slot.job?.reject(new Error(message));
        slot.job = null;
        this.pump();
      };
      slot.w.onerror = (e) => retire(e.message || '音频合成线程出错');
      slot.w.onmessageerror = () => retire('音频合成线程返回的数据无法读取');
      return slot;
    });

    let done = 0;
    // 先渲染耗时长的，尾部更均衡
    const order = [...specs].sort((a, b) => b.dur * b.sr - a.dur * a.sr);
    this.ready = Promise.all(
      order.map(async (spec) => {
        const [pcm] = await this.submit({ type: 'asset', spec });
        const buf = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: spec.sr });
        buf.getChannelData(0).set(pcm);
        this.buffers.set(spec.key, buf);
        this.onProgress(++done, specs.length);
      }),
    ).then(() => undefined);
    // 错误由等待 ready 的调用方处理，这里只避免未处理拒绝
    this.ready.catch(() => {});
  }

  buffer(key: string): AudioBuffer | undefined {
    return this.buffers.get(key);
  }

  async ir(req: IrRequest): Promise<[Float32Array, Float32Array]> {
    const [l, r] = await this.submit({ type: 'ir', req }, true);
    return [l, r];
  }

  private submit(
    m: { type: 'asset'; spec: AssetSpec } | { type: 'ir'; req: IrRequest },
    urgent = false,
  ): Promise<Float32Array[]> {
    return new Promise((resolve, reject) => {
      const job = { ...m, id: this.nextId++, resolve, reject } as Job;
      if (urgent) this.queue.unshift(job);
      else this.queue.push(job);
      this.pump();
    });
  }

  private pump() {
    if (this.workers.length === 0) {
      for (const job of this.queue.splice(0)) job.reject(new Error('音频合成线程全部失效，请刷新页面'));
      return;
    }
    for (const slot of this.workers) {
      if (slot.job || this.queue.length === 0) continue;
      const job = this.queue.shift()!;
      slot.job = job;
      const { resolve: _r, reject: _j, ...msg } = job;
      slot.w.postMessage(msg);
    }
  }

  dispose() {
    for (const s of this.workers) s.w.terminate();
  }
}
