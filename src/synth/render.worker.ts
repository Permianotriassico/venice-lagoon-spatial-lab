import { generateIr } from '../audio/ir';
import type { IrRequest } from '../audio/ir';
import { renderAsset } from './render';
import type { AssetSpec } from './spec';

export type RenderRequest =
  | { id: number; type: 'asset'; spec: AssetSpec }
  | { id: number; type: 'ir'; req: IrRequest };

export type RenderReply = { id: number; data: Float32Array[] } | { id: number; error: string };

self.onmessage = (e: MessageEvent<RenderRequest>) => {
  const m = e.data;
  try {
    const data = m.type === 'asset' ? [renderAsset(m.spec)] : generateIr(m.req);
    const reply: RenderReply = { id: m.id, data };
    self.postMessage(reply, { transfer: data.map((d) => d.buffer as ArrayBuffer) });
  } catch (err) {
    const reply: RenderReply = { id: m.id, error: err instanceof Error ? err.message : String(err) };
    self.postMessage(reply);
  }
};
