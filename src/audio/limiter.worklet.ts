import { LimiterCore } from './limiterCore';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class LimiterProcessor extends AudioWorkletProcessor {
  private readonly core = new LimiterCore(sampleRate);
  private readonly spare = new Float32Array(128);
  private blocks = 0;
  private acc = { inL: 0, inR: 0, outL: 0, outR: 0, minGain: 1 };

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const input = inputs[0];
    const [l, r = this.spare] = outputs[0];
    if (input.length > 0) {
      l.set(input[0]);
      r.set(input[1] ?? input[0]);
    }
    const m = this.core.process(l, r);
    const a = this.acc;
    a.inL = Math.max(a.inL, m.inL);
    a.inR = Math.max(a.inR, m.inR);
    a.outL = Math.max(a.outL, m.outL);
    a.outR = Math.max(a.outR, m.outR);
    a.minGain = Math.min(a.minGain, m.minGain);
    if (++this.blocks >= 12) {
      this.port.postMessage(a);
      this.acc = { inL: 0, inR: 0, outL: 0, outR: 0, minGain: 1 };
      this.blocks = 0;
    }
    return true;
  }
}

registerProcessor('brickwall-limiter', LimiterProcessor);
