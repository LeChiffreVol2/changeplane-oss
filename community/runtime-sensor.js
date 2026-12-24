// Opt-in Node instrumentation for operator-selected asynchronous operations.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { types } from 'node:util';

// Never read thrown objects' messages, stacks, getters or constructor names.
const classes = new Map([TypeError, RangeError, ReferenceError, SyntaxError, URIError, AggregateError, Error]
  .map(type => [type.prototype, type.name]));
const exceptionClass = error => types.isNativeError(error) ? classes.get(Object.getPrototypeOf(error)) ?? 'Other' : 'Other';

export function createRuntimeSensor({ service, environment, revision, capacity = 1000, deployment }) {
  if (![service, environment].every(value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/u.test(value))
    || typeof revision !== 'string' || !/^[0-9a-f]{40}$/u.test(revision)
    || !Number.isInteger(capacity) || capacity < 1 || capacity > 10_000) throw new TypeError('Invalid sensor configuration');
  const context = new AsyncLocalStorage();
  const attributes = Object.entries({ 'service.name': service, 'service.version': revision, 'deployment.environment.name': environment })
    .map(([key, stringValue]) => ({ key, value: { stringValue } }));
  if (deployment !== undefined) {
    if (deployment?.gitSha !== revision || typeof deployment.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(deployment.id)
      || !Number.isSafeInteger(deployment.generation) || deployment.generation < 1 || typeof deployment.artifactSha256 !== 'string'
      || !/^[a-f0-9]{64}$/u.test(deployment.artifactSha256)) throw new TypeError('Invalid sensor deployment');
    attributes.push({ key: 'changeplane.deployment.id', value: { stringValue: deployment.id } },
      { key: 'changeplane.deployment.generation', value: { stringValue: String(deployment.generation) } },
      { key: 'changeplane.artifact.sha256', value: { stringValue: deployment.artifactSha256 } });
  }
  const epoch = BigInt(Date.now()) * 1_000_000n - process.hrtime.bigint();
  let completed = [], inFlight = 0, dropped = 0;
  function recordException(error) {
    const span = context.getStore();
    if (!span || span.endTimeUnixNano) return false;
    span.events ??= [];
    if (span.events.length >= 4) { span.droppedEventsCount = (span.droppedEventsCount ?? 0) + 1; return false; }
    span.events.push({ name: 'exception', timeUnixNano: String(epoch + process.hrtime.bigint()),
      attributes: [{ key: 'exception.type', value: { stringValue: exceptionClass(error) } }] });
    return true;
  }
  return {
    recordException,
    markFailed() {
      const span = context.getStore();
      if (!span || span.endTimeUnixNano) return false;
      span.status.code = 2;
      return true;
    },
    recordFlag(name, enabled) {
      const span = context.getStore();
      if (!span || span.endTimeUnixNano || typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(name)
        || typeof enabled !== 'boolean') return false;
      const key = 'changeplane.flag.' + name;
      span.attributes ??= [];
      if (span.attributes.length >= 4 || span.attributes.some(item => item.key === key)) {
        span.droppedAttributesCount = (span.droppedAttributesCount ?? 0) + 1;
        return false;
      }
      span.attributes.push({ key, value: { boolValue: enabled } });
      return true;
    },
    async observe(operation, work) {
      if (typeof operation !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/u.test(operation) || typeof work !== 'function') {
        throw new TypeError('Expected a static operation label and callback');
      }
      if (completed.length + inFlight >= capacity) {
        dropped++;
        return context.exit(work);
      }
      const parent = context.getStore();
      const span = { name: operation, traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
        spanId: randomBytes(8).toString('hex'), ...(parent ? { parentSpanId: parent.spanId } : {}),
        startTimeUnixNano: String(epoch + process.hrtime.bigint()), status: { code: 1 } };
      inFlight++;
      try { return await context.run(span, work); }
      catch (error) { span.status.code = 2; context.run(span, recordException, error); throw error; }
      finally {
        span.endTimeUnixNano = String(epoch + process.hrtime.bigint());
        completed.push(span);
        inFlight--;
      }
    },
    drain() {
      const spans = completed, droppedOperations = dropped;
      completed = [];
      dropped = 0;
      return { droppedOperations, export: { resourceSpans: [{ resource: { attributes: structuredClone(attributes) },
        scopeSpans: [{ scope: { name: 'changeplane' }, spans }] }] } };
    },
  };
}
