type Owner = 'transfer' | 'webcam';
type Link = 'offline' | 'connecting' | 'online' | 'backoff' | 'waiting';
export type Effect =
  | { kind: 'connect' | 'close'; attempt: number; owner?: Owner }
  | { kind: 'grant' | 'drain'; lease: number; owner: Owner };

const backoff = [2000, 5000, 15000];
const fields = ['firmware','client','transport','desktop','bridge','windows','driver','api'] as const;
export type SessionConfiguration = Readonly<Record<typeof fields[number], string>>;
function configurationKey(value?: SessionConfiguration) {
  if (!value || !fields.every(k => typeof value[k] === 'string' && value[k].trim())) return;
  return JSON.stringify(fields.map(k => value[k]));
}

/** One serialized desktop coordinator per bound camera. now() is monotonic milliseconds. */
export function sessionPolicy(now: () => number, emit: (effect: Effect) => void,
  approved: readonly SessionConfiguration[] = []) {
  // Only trusted HW-02 approvals belong here. Snapshot them independently of observations.
  const supported = new Set(approved.map(configurationKey));
  let observed: string | undefined;
  let revoked = false;
  let link: Link = 'offline';
  let attempt = 0;
  let retry = backoff.length; // Initial absence goes straight to waiting.
  let due: number | undefined;
  let serial = 0;
  const active = new Map<Owner, {lease:number; draining:boolean; mp4:boolean}>();
  function primary(): Owner | undefined { return active.has('webcam') ? 'webcam' : active.has('transfer') ? 'transfer' : undefined; }
  function draining() { return [...active.values()].some(entry => entry.draining); }
  let next: Owner | undefined;

  function connect() {
    if (link === 'connecting' || link === 'online' || draining()) return;
    link = 'connecting';
    due = undefined;
    emit({ kind: 'connect', attempt: ++attempt, owner:primary() });
  }

  function schedule() {
    if (retry < backoff.length) {
      link = 'backoff';
      due = now() + backoff[retry++];
    } else {
      link = 'waiting';
      due = now() + 60000;
    }
  }

  function drain(owner: Owner) {
    const entry = active.get(owner);
    if (entry && !entry.draining) {
      entry.draining = true;
      emit({ kind: 'drain', owner, lease:entry.lease });
    }
  }

  function revoke() {
    revoked = true;
    if (active.size === 2) drain('transfer');
  }

  function disconnect() {
    const close = link === 'online' || link === 'connecting';
    link = 'offline';
    due = next = undefined;
    retry = backoff.length;
    observed = undefined;
    if (close) emit({ kind: 'close', attempt, owner:primary() });
    drain('transfer'); drain('webcam');
  }

  function acquire(request: Owner, operation?: 'mp4-read') {
    if (link !== 'online' || active.has(request) || draining()) return;
    if (active.size) {
      if (revoked || !observed || !supported.has(observed)) return;
      if (!(request === 'transfer' ? operation === 'mp4-read' : request === 'webcam' && active.get('transfer')?.mp4)) return;
    }
    const lease = ++serial;
    active.set(request, {lease, draining:false, mp4:request === 'transfer' && operation === 'mp4-read'});
    emit({ kind: 'grant', owner:request, lease });
    return lease;
  }

  return {
    get state() { const owner = primary(); return { link, attempt, owner, lease:owner && active.get(owner)?.lease,
      transferLease:active.get('transfer')?.lease, webcamLease:active.get('webcam')?.lease,
      due, draining:draining(), notice:revoked ? 'Concurrent use unavailable' : undefined }; },
    observeConfiguration(value?: SessionConfiguration) {
      if (link !== 'online') return;
      const key = configurationKey(value);
      if (observed && supported.has(observed) && key !== observed) revoke();
      observed = key;
    },
    concurrentFailure(_reason: 'frame-loss' | 'copy-mismatch' | 'inconclusive') { revoke(); },
    connect, disconnect, acquire,
    tick() { if (due !== undefined && now() >= due) connect(); },
    networkAvailable() { if (link === 'waiting') connect(); },
    result(id: number, outcome: 'verified' | 'absent' | 'blocked') {
      if (id !== attempt || link !== 'connecting') return;
      if (outcome === 'verified') link = 'online';
      else if (outcome === 'blocked') {
        // The adapter has already finished and cleaned up this failed attempt.
        link = 'offline';
        disconnect();
      }
      else schedule();
    },
    lost(id: number) {
      if (id !== attempt || link !== 'online') return;
      retry = 0;
      schedule();
      next = undefined;
      observed = undefined;
      if (active.size === 2) revoke();
      drain('transfer');
    },
    switchOwner(displayedLease: number, request: Owner) {
      const owner = primary();
      if (link !== 'online' || !owner || active.size !== 1 || draining() || active.get(owner)?.lease !== displayedLease || owner === request) return false;
      next = request;
      drain(owner);
      return true;
    },
    stopWebcam(displayedLease: number) {
      if (active.get('webcam')?.lease !== displayedLease) return;
      next = undefined;
      if (link === 'online') drain('webcam');
      else disconnect();
    },
    release(id: number) {
      const owner = [...active].find(([, entry]) => entry.lease === id)?.[0];
      if (!owner) return;
      const stopRecovery = owner === 'webcam' && link !== 'online';
      const target = next;
      active.delete(owner);
      next = undefined;
      if (stopRecovery) disconnect();
      else if (target) acquire(target);
    },
  };
}
