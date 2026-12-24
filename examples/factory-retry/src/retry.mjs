export function makeRetry(request) {
  let pending;
  return () => {
    if (!pending) {
      pending = Promise.resolve().then(request).finally(() => { pending = undefined; });
    }
    return pending;
  };
}
