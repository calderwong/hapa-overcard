import { createElement, useId, useRef, useState } from 'react';
import { useOvercardSnapshot, useOvercardStore } from './provider';
import type { PendingSyncCommand } from './sync-adapter';

export interface OvercardRecoveryAdapter {
  pendingCommands(): PendingSyncCommand[];
  retryPending(queueId: string, options?: { rebase?: boolean; signal?: AbortSignal }): Promise<unknown>;
  discardPending(queueId: string): boolean;
}

export interface OvercardConnectionStatusProps {
  adapter?: OvercardRecoveryAdapter;
  onEnsureHost?: () => Promise<unknown>;
  className?: string;
  defaultOpen?: boolean;
}

export function OvercardConnectionStatus(props: OvercardConnectionStatusProps) {
  const snapshot = useOvercardSnapshot();
  const store = useOvercardStore();
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  const [busyId, setBusyId] = useState('');
  const [result, setResult] = useState('');
  const summaryRef = useRef<HTMLButtonElement>(null);
  const detailsId = useId();
  const pending = props.adapter?.pendingCommands() ?? [];
  const state = connectionState(snapshot);
  const label = state === 'conflict' ? `Conflict ${snapshot.sync.conflictCount}` : state === 'pending' ? `Pending ${snapshot.sync.pendingCount}` : labelFor(state);

  const reconnect = async () => {
    setBusyId('reconnect'); setResult('');
    try {
      await props.onEnsureHost?.();
      await store.reconnectNow();
      const next = store.getSnapshot();
      if (next.status !== 'ready') throw new Error(next.lastError || 'Shared host is still unavailable.');
      setResult('Connected to the shared host. Pending changes, if any, still require an explicit sync action.');
    } catch (error) { setResult(error instanceof Error ? error.message : String(error)); }
    finally { setBusyId(''); }
  };
  const recover = async (entry: PendingSyncCommand, rebase = false) => {
    if (!props.adapter) return;
    setBusyId(entry.queueId); setResult('');
    try { await props.adapter.retryPending(entry.queueId, { rebase }); setResult(rebase ? 'Conflict explicitly rebased and synchronized.' : 'Pending command synchronized.'); }
    catch (error) { setResult(error instanceof Error ? error.message : String(error)); }
    finally { setBusyId(''); }
  };
  const close = () => {
    setOpen(false);
    queueMicrotask(() => summaryRef.current?.focus());
  };

  return createElement('section', { className: ['hapa-overcard', 'hapa-overcard-connection', props.className].filter(Boolean).join(' '), 'data-connection-state': state }, [
    createElement('button', { key: 'summary', ref: summaryRef, type: 'button', className: 'hapa-overcard-connection__summary', onClick: () => setOpen((value) => !value), 'aria-expanded': open, 'aria-controls': detailsId }, [
      createElement('span', { key: 'pattern', 'aria-hidden': 'true' }, '●'),
      createElement('span', { key: 'label', role: state === 'conflict' ? 'alert' : 'status', 'aria-live': state === 'conflict' ? 'assertive' : 'polite' }, label),
    ]),
    open ? createElement('div', { key: 'details', id: detailsId, className: 'hapa-overcard-connection__details', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Shared Hand connection and recovery', onKeyDown: (event) => { if (event.key === 'Escape') { event.preventDefault(); close(); } } }, [
      createElement('header', { key: 'header' }, [createElement('strong', { key: 'title' }, label), createElement('button', { key: 'close', type: 'button', onClick: close }, 'Close')]),
      createElement('dl', { key: 'facts' }, [
        fact('Connection', snapshot.sync.connection), fact('Revision', String(snapshot.revision)),
        snapshot.sync.reconnectAttempt ? fact('Reconnect attempt', String(snapshot.sync.reconnectAttempt)) : null,
        snapshot.sync.nextRetryAt ? fact('Next retry', snapshot.sync.nextRetryAt) : null,
      ]),
      snapshot.lastError ? createElement('p', { key: 'error', className: 'hapa-overcard-connection__error' }, snapshot.lastError) : null,
      state !== 'online' ? createElement('button', { key: 'reconnect', type: 'button', disabled: busyId === 'reconnect', onClick: () => void reconnect() }, busyId === 'reconnect' ? 'Connecting…' : 'Reconnect host') : null,
      pending.length ? createElement('ul', { key: 'pending', className: 'hapa-overcard-connection__pending', 'aria-label': 'Pending shared commands' }, pending.map((entry) => createElement('li', { key: entry.queueId }, [
        createElement('span', { key: 'identity' }, `${entry.status}: ${entry.recordKey || entry.type}`),
        createElement('small', { key: 'revision' }, `expected revision ${entry.expectedRevision}${entry.actualRevision === undefined ? '' : ` · actual ${entry.actualRevision}`}`),
        createElement('div', { key: 'actions' }, [
          createElement('button', { key: 'retry', type: 'button', disabled: busyId === entry.queueId, onClick: () => void recover(entry) }, 'Retry'),
          entry.status === 'conflict' ? createElement('button', { key: 'rebase', type: 'button', disabled: busyId === entry.queueId, onClick: () => void recover(entry, true) }, 'Rebase') : null,
          createElement('button', { key: 'discard', type: 'button', onClick: () => { props.adapter?.discardPending(entry.queueId); setResult('Pending command discarded; shared state was not changed.'); } }, 'Discard'),
        ]),
      ]))) : createElement('p', { key: 'none' }, 'No pending shared commands.'),
      result ? createElement('p', { key: 'result', role: 'status', 'aria-live': 'polite' }, result) : null,
    ]) : null,
  ]);
}

function connectionState(snapshot: ReturnType<typeof useOvercardSnapshot>) {
  if (snapshot.sync.conflictCount) return 'conflict';
  if (snapshot.sync.pendingCount) return 'pending';
  if (snapshot.status === 'starting') return 'connecting';
  const error = String(snapshot.lastError || '').toLowerCase();
  if (/wrong.service|not expose.*protocol/.test(error)) return 'wrong-service';
  if (/origin|cors/.test(error)) return 'origin-blocked';
  if (/unauthor|http 401|http 403/.test(error)) return 'unauthorized';
  if (/incompat|package|protocol/.test(error)) return 'incompatible';
  if (snapshot.sync.connection === 'reconnecting') return 'reconnecting';
  if (snapshot.status === 'ready' && snapshot.sync.connection === 'online') return 'online';
  return 'offline';
}
function labelFor(state: string) { return ({ connecting: 'Connecting', reconnecting: 'Reconnecting', online: 'Online', offline: 'Offline', 'wrong-service': 'Wrong service', 'origin-blocked': 'Origin blocked', unauthorized: 'Unauthorized', incompatible: 'Update required' } as Record<string, string>)[state] ?? state; }
function fact(term: string, detail: string) { return createElement('div', { key: term }, [createElement('dt', { key: 'term' }, term), createElement('dd', { key: 'detail' }, detail)]); }
