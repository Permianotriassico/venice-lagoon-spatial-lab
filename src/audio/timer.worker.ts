/** Worker 中的定时器不受后台标签页节流影响 */
let id: ReturnType<typeof setInterval> | undefined;
self.onmessage = (e: MessageEvent<number>) => {
  clearInterval(id);
  id = setInterval(() => self.postMessage(0), e.data);
};
