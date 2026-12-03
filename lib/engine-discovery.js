// 配置变更会使正在检测的目录过时。只发布最新一轮，多个窗口同时刷新时共用同一份结果。
export function engineDiscovery({ detect, publish, onError, now = Date.now }) {
  let pending;
  let version = 0;
  let refreshedAt = -Infinity;
  async function scan() {
    let started;
    do {
      started = version;
      try {
        const next = await detect();
        if (started === version) {
          publish(next);
          refreshedAt = now();
        }
      } catch (err) {
        onError(err);
      }
    } while (version !== started);
  }
  return function refresh(invalidate = false, maxAge = 0) {
    if (invalidate) version++;
    if (pending) return pending;
    if (!invalidate && now() - refreshedAt < maxAge) return Promise.resolve();
    pending = scan().finally(() => { pending = undefined; });
    return pending;
  };
}
