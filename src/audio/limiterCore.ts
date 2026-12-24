/**
 * 立体声联动的前瞻砖墙限制器。
 * 所需增益 → 窗口最小值保持 → 平滑释放 → 滑动平均（平滑起控），再乘到延迟后的信号。
 * 平均窗口内的每个值都不大于对应样本所需增益，因此输出样本峰值严格不超过上限。
 */
export class LimiterCore {
  readonly lookahead: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly avg: Float64Array;
  private readonly dqVal: Float64Array;
  private readonly dqIdx: Float64Array;
  private readonly size: number;
  private head = 0;
  private count = 0;
  private n = 0;
  private env = 1;
  private sum: number;
  private readonly release: number;

  constructor(
    sampleRate: number,
    readonly ceiling = 10 ** (-1 / 20),
    lookaheadMs = 4,
    releaseMs = 120,
  ) {
    this.lookahead = Math.max(1, Math.round((sampleRate * lookaheadMs) / 1000));
    this.size = this.lookahead + 1;
    this.bufL = new Float32Array(this.size);
    this.bufR = new Float32Array(this.size);
    this.avg = new Float64Array(this.size).fill(1);
    this.dqVal = new Float64Array(this.size + 1);
    this.dqIdx = new Float64Array(this.size + 1);
    this.sum = this.size;
    this.release = 1 - Math.exp(-1 / ((sampleRate * releaseMs) / 1000));
  }

  /** 原位处理；返回本块的输入峰值、输出峰值与最小增益 */
  process(l: Float32Array, r: Float32Array) {
    const { size, dqVal, dqIdx, ceiling } = this;
    const cap = size + 1;
    let inL = 0;
    let inR = 0;
    let outL = 0;
    let outR = 0;
    let minGain = 1;
    for (let i = 0; i < l.length; i++) {
      // 非有限值会永久污染增益状态，直接当作静音
      const xl = Number.isFinite(l[i]) ? l[i] : 0;
      const xr = Number.isFinite(r[i]) ? r[i] : 0;
      const al = Math.abs(xl);
      const ar = Math.abs(xr);
      if (al > inL) inL = al;
      if (ar > inR) inR = ar;
      const peak = al > ar ? al : ar;
      const need = peak > ceiling ? ceiling / peak : 1;

      while (this.count > 0 && dqVal[(this.head + this.count - 1) % cap] >= need) this.count--;
      const tail = (this.head + this.count) % cap;
      dqVal[tail] = need;
      dqIdx[tail] = this.n;
      this.count++;
      if (dqIdx[this.head] <= this.n - size) {
        this.head = (this.head + 1) % cap;
        this.count--;
      }
      const held = dqVal[this.head];
      this.env = held < this.env ? held : this.env + (held - this.env) * this.release;

      const pos = this.n % size;
      this.sum += this.env - this.avg[pos];
      this.avg[pos] = this.env;
      let g = this.sum / size;
      if (g > 1) g = 1;
      if (g < minGain) minGain = g;

      this.bufL[pos] = xl;
      this.bufR[pos] = xr;
      const rd = (pos + 1) % size;
      // 末端夹取只用于吸收浮点舍入误差
      const yl = Math.max(-ceiling, Math.min(ceiling, this.bufL[rd] * g));
      const yr = Math.max(-ceiling, Math.min(ceiling, this.bufR[rd] * g));
      l[i] = yl;
      r[i] = yr;
      if (Math.abs(yl) > outL) outL = Math.abs(yl);
      if (Math.abs(yr) > outR) outR = Math.abs(yr);
      this.n++;
    }
    return { inL, inR, outL, outR, minGain };
  }
}
