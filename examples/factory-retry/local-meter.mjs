import net from 'node:net';
import dgram from 'node:dgram';

// Installed only in the benchmark driver and its selector workers.
// The sandbox is the independent boundary for native code and children.
export function meter(install=false) {
  const events = [];
  function attempt(service) {
    events.push({service,decision:'DENIED'});
    throw new Error('offline');
  }
  function block(input) {
    const uri = String(input?.url ?? input);
    return attempt(uri.includes('github') ? (uri.includes('/actions/')?'actions':'github')
      : uri.includes('inference') ? 'hosted' : 'other');
  }
  if (install) {
    globalThis.fetch = block;
    net.Socket.prototype.connect = () => attempt('socket');
    dgram.Socket.prototype.send = () => attempt('datagram');
  }
  return {events,attempt,block};
}
