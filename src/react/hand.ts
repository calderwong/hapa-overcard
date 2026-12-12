import { Fragment, createElement, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  applyCollectionCommand,
  commandFromHeldEntity,
  pickUpEntity,
  setActiveHand,
  type CollectionCommand,
  type CollectionLedgerState,
  type CollectionMutationReceipt,
  type EntityCollection,
  type EntityRef,
  type TransientHeldEntity,
} from '../core';
import type { JSONValue } from '../core/schema';
import { EntityFace, useOvercardPickup } from './provider';
import { useOvercardCatalog, useOvercardCollections, useOvercardSnapshot, useOvercardStore } from './provider';
import {
  compactHandMode,
  clampHandFloatingGeometry,
  dockedHandMode,
  expandedHandMode,
  floatingHandMode,
  isCompactHandMode,
  isDockedHandMode,
  loadHandPresentationPreference,
  resolveInitialHandPresentationMode,
  saveHandPresentationPreference,
  type OvercardCollectionManagerIntent,
  type OvercardFloatingGeometry,
  type OvercardHandPresentationMode,
  type OvercardLibraryIntent,
  type OvercardPreferenceStorage,
} from './hand-presentation';

export interface OvercardHandProps {
  surfaceId: string;
  operatorId: string;
  className?: string;
  defaultDocked?: boolean;
  defaultCompact?: boolean;
  presentationMode?: OvercardHandPresentationMode;
  defaultPresentationMode?: OvercardHandPresentationMode;
  onPresentationModeChange?: (mode: OvercardHandPresentationMode) => void;
  preferenceStorage?: OvercardPreferenceStorage;
  floatingGeometry?: OvercardFloatingGeometry;
  onFloatingGeometryChange?: (geometry: OvercardFloatingGeometry) => void;
  dockTarget?: HTMLElement | null;
  portalTarget?: HTMLElement | null;
  onOpenManager?: (intent: OvercardCollectionManagerIntent) => void;
  onOpenLibrary?: (intent: OvercardLibraryIntent) => void;
  heldEntity?: TransientHeldEntity | null;
  onHeldEntityChange?: (held: TransientHeldEntity | null) => void;
  clock?: () => string;
  idFactory?: () => string;
}

export function OvercardHand(props: OvercardHandProps) {
  const collections = useOvercardCollections();
  const catalog = useOvercardCatalog();
  const store = useOvercardStore();
  const snapshot = useOvercardSnapshot();
  const allCollections = useMemo(() => Object.values(collections.collections), [collections]);
  const [kind, setKind] = useState<EntityCollection['kind']>('hand');
  const visible = allCollections.filter((collection) => collection.kind === kind);
  const activePreference = collections.activeHands[props.surfaceId];
  const preferredId = activePreference?.collectionId ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(preferredId);
  const pickupState = useOvercardPickup();
  const [lastReceipt, setLastReceipt] = useState<CollectionMutationReceipt | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fallbackPresentationMode = resolveInitialHandPresentationMode(props);
  const [uncontrolledMode, setUncontrolledMode] = useState<OvercardHandPresentationMode>(() =>
    loadHandPresentationPreference(props.preferenceStorage, props.surfaceId, props.operatorId, fallbackPresentationMode).mode);
  const [uncontrolledGeometry, setUncontrolledGeometry] = useState<OvercardFloatingGeometry>(() =>
    loadHandPresentationPreference(props.preferenceStorage, props.surfaceId, props.operatorId, fallbackPresentationMode).geometry ?? defaultFloatingGeometry());
  const mode = props.presentationMode ?? uncontrolledMode;
  const floatingGeometry = props.floatingGeometry ?? uncontrolledGeometry;
  const docked = isDockedHandMode(mode);
  const compact = isCompactHandMode(mode);
  const sharedWritable = snapshot.status === 'ready' && snapshot.sync.connection === 'online';
  const dragRef = useRef<{ pointerId: number; pointerX: number; pointerY: number; x: number; y: number } | null>(null);
  const managerRef = useRef<HTMLDivElement>(null);
  const managerTriggerRef = useRef<HTMLButtonElement>(null);
  const priorDockedRef = useRef(docked);
  const [focusIndex, setFocusIndex] = useState(0);
  const held = props.heldEntity === undefined ? pickupState.held : props.heldEntity;
  const selected = collections.collections[selectedId ?? ''] ?? visible[0] ?? null;

  useEffect(() => {
    if (preferredId && collections.collections[preferredId]) setSelectedId(preferredId);
  }, [preferredId, collections.collections]);
  useEffect(() => {
    if (!selected && visible[0]) setSelectedId(visible[0].id);
  }, [selected, visible]);
  useEffect(() => {
    if (props.presentationMode !== undefined) return;
    saveHandPresentationPreference(props.preferenceStorage, {
      schema: 'hapa.overcard-hand-presentation.v1', surfaceId: props.surfaceId, operatorId: props.operatorId, mode,
      geometry: floatingGeometry,
    });
  }, [floatingGeometry, mode, props.operatorId, props.preferenceStorage, props.presentationMode, props.surfaceId]);

  const setMode = (next: OvercardHandPresentationMode) => {
    if (props.presentationMode === undefined) setUncontrolledMode(next);
    props.onPresentationModeChange?.(next);
  };
  const setGeometry = (next: OvercardFloatingGeometry) => {
    const viewport = typeof window === 'undefined' ? { width: next.viewportWidth, height: next.viewportHeight } : { width: window.innerWidth, height: window.innerHeight };
    const clamped = clampHandFloatingGeometry(next, viewport);
    if (props.floatingGeometry === undefined) setUncontrolledGeometry(clamped);
    props.onFloatingGeometryChange?.(clamped);
  };
  useEffect(() => {
    if (docked || typeof window === 'undefined') return;
    const clampToViewport = () => setGeometry(floatingGeometry);
    window.addEventListener('resize', clampToViewport);
    window.visualViewport?.addEventListener('resize', clampToViewport);
    return () => {
      window.removeEventListener('resize', clampToViewport);
      window.visualViewport?.removeEventListener('resize', clampToViewport);
    };
  }, [docked, floatingGeometry]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cancelMove = () => { dragRef.current = null; };
    window.addEventListener('blur', cancelMove);
    return () => { window.removeEventListener('blur', cancelMove); dragRef.current = null; };
  }, []);
  useEffect(() => {
    const wasDocked = priorDockedRef.current;
    priorDockedRef.current = docked;
    if (!docked || wasDocked || typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const target = props.dockTarget;
      const focusTarget = target?.querySelector<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])') ?? target;
      focusTarget?.focus?.();
    });
  }, [docked, props.dockTarget]);

  const now = () => props.clock?.() ?? new Date().toISOString();
  const nextId = () => props.idFactory?.() ?? globalThis.crypto?.randomUUID?.() ?? `hand-${Date.now()}`;
  const setHeld = (value: TransientHeldEntity | null) => {
    if (props.heldEntity === undefined) pickupState.setHeld(value);
    props.onHeldEntityChange?.(value);
  };

  const persistLedger = async (ledger: CollectionLedgerState, summary: string) => {
    if (!sharedWritable) {
      setError('Shared Hand is offline. Reconnect before changing shared collections; this action was not queued.');
      return false;
    }
    setBusy(true);
    setError('');
    try {
      await store.dispatch('state.upsert', {
        record: {
          kind: 'collection-ledger',
          id: 'shared',
          value: ledger as unknown as JSONValue,
          summary,
        },
      });
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const switchCollection = async (collectionId: string) => {
    const collection = collections.collections[collectionId];
    setSelectedId(collectionId);
    if (!collection || collection.kind !== 'hand') return;
    const at = now();
    try {
      const receipt = setActiveHand(collections, {
        surfaceId: props.surfaceId,
        collectionId,
        expectedRevision: activePreference?.revision ?? 0,
        actor: props.operatorId,
        at,
        provenance: { source: `${props.surfaceId}:hand-switcher`, actor: props.operatorId, createdAt: at, traceId: nextId() },
      });
      await persistLedger(receipt.state, `Active Hand: ${collection.name}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const createPersonalHand = async () => {
    const at = now();
    const id = `operator:${props.operatorId}:personal-hand`;
    const next = structuredClone(collections);
    if (!next.collections[id]) {
      next.collections[id] = {
        schema: 'hapa.entity-collection.v2', id, sourceSystem: 'hapa-overcard',
        owner: { kind: 'operator', id: props.operatorId }, kind: 'hand', name: 'My Hand', members: [],
        capacity: 9, visibility: 'private', revision: 1, updatedAt: at, activeForSurfaces: [props.surfaceId],
      };
    }
    const activated = setActiveHand(next, {
      surfaceId: props.surfaceId, collectionId: id, expectedRevision: activePreference?.revision ?? 0,
      actor: props.operatorId, at,
      provenance: { source: `${props.surfaceId}:create-hand`, actor: props.operatorId, createdAt: at, traceId: nextId() },
    });
    await persistLedger(activated.state, 'Created personal Hand');
  };

  const pickup = (entity: EntityRef) => {
    if (!selected) return;
    setHeld(pickUpEntity({ entity, surfaceId: props.surfaceId, originCollectionId: selected.id, actor: props.operatorId, at: now() }));
  };

  const putHeldInSelected = async () => {
    if (!held || !selected) return;
    const source = held.originCollectionId ? collections.collections[held.originCollectionId] : null;
    const sameOwner = source && `${source.owner.kind}:${source.owner.id}` === `${selected.owner.kind}:${selected.owner.id}`;
    const operation = !source ? 'copy' : sameOwner ? 'move' : selected.owner.kind === 'avatar' ? 'assign' : 'lend';
    const at = now();
    try {
      const command = commandFromHeldEntity(held, {
        id: nextId(), operation, toCollectionId: selected.id, actor: props.operatorId, at,
        ...(source ? { expectedFromRevision: source.revision } : {}),
        expectedToRevision: selected.revision,
        provenance: { source: `${props.surfaceId}:held-drop`, actor: props.operatorId, createdAt: at, traceId: nextId() },
      });
      const receipt = applyCollectionCommand(collections, command);
      if (await persistLedger(receipt.state, `${operation} ${held.entity.label || held.entity.entityId}`)) {
        setLastReceipt(receipt);
        setHeld(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const eject = async (entity: EntityRef) => {
    if (!selected) return;
    const at = now();
    const command: CollectionCommand = {
      id: nextId(), operation: 'remove', entity, fromCollectionId: selected.id,
      expectedFromRevision: selected.revision, actor: props.operatorId, at,
      provenance: { source: `${props.surfaceId}:eject`, actor: props.operatorId, createdAt: at, traceId: nextId() },
    };
    try {
      const receipt = applyCollectionCommand(collections, command);
      if (await persistLedger(receipt.state, `Ejected ${entity.label || entity.entityId}`)) setLastReceipt(receipt);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const undo = async () => {
    if (!lastReceipt) return;
    try {
      const receipt = applyCollectionCommand(collections, lastReceipt.inverse);
      if (await persistLedger(receipt.state, `Undo ${lastReceipt.operation}`)) setLastReceipt(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const count = selected?.members.length ?? 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault(); setFocusIndex((index) => count ? (index + 1) % count : 0);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault(); setFocusIndex((index) => count ? (index - 1 + count) % count : 0);
    } else if (event.key === 'Escape') setHeld(null);
    else if (event.key === 'Enter' && selected?.members[focusIndex]) pickup(selected.members[focusIndex]);
    else if ((event.key === 'Delete' || event.key === 'Backspace') && selected?.members[focusIndex]) void eject(selected.members[focusIndex]);
  };

  const ownerLabel = selected ? `${selected.owner.kind === 'operator' ? 'Personal' : selected.owner.kind === 'avatar' ? 'Avatar' : selected.owner.kind} · ${selected.owner.id}` : 'No collection';
  const capacity = selected?.capacity ?? null;
  const focusedMember = selected?.members[focusIndex];
  const focusedMemberDomId = focusedMember ? memberDomId(props.surfaceId, focusedMember) : undefined;
  const connectionLabel = snapshot.sync.conflictCount
    ? `Conflict ${snapshot.sync.conflictCount}`
    : snapshot.sync.pendingCount
      ? `Pending ${snapshot.sync.pendingCount}`
      : snapshot.status === 'starting'
        ? 'Connecting'
        : snapshot.sync.connection === 'reconnecting'
          ? 'Reconnecting'
          : snapshot.status === 'ready'
            ? 'Online'
            : 'Offline';
  const sectionProps = {
    className: ['hapa-overcard', 'hapa-overcard-hand', docked ? 'is-docked' : 'is-floating', compact ? 'is-compact' : '', props.className].filter(Boolean).join(' '),
    'data-surface-id': props.surfaceId,
    'data-owner-scope': selected ? `${selected.owner.kind}:${selected.owner.id}` : 'none',
    'data-presentation-mode': mode,
    'data-connection-state': snapshot.sync.connection,
    'data-has-dock-target': props.dockTarget ? 'true' : 'false',
    'data-has-portal-target': props.portalTarget ? 'true' : 'false',
    onKeyDown,
    tabIndex: 0,
    'aria-label': 'Shared Overcard Hand and Decks',
    'aria-activedescendant': focusedMemberDomId,
  };
  const memberCards = (summary: boolean) => (selected?.members.slice(0, summary ? 3 : undefined).map((member, index) => {
    const key = `${member.sourceSystem}:${member.entityType}:${member.entityId}`;
    const catalogEntity = catalog[key] as (EntityRef & { rendererId?: string }) | undefined;
    return createElement('article', { key, id: memberDomId(props.surfaceId, member), role: 'listitem', className: index === focusIndex ? 'is-focused' : '', 'aria-current': index === focusIndex ? 'true' : undefined, 'data-entity-key': key }, [
      createElement('button', { key: 'pickup', type: 'button', className: 'hapa-overcard-hand__face', onClick: () => pickup(member), 'aria-label': `Pick up ${member.label || member.entityId}` },
        createElement(EntityFace, { entity: catalogEntity ?? member, rendererId: catalogEntity?.rendererId, compact: true, selected: held?.entity.entityId === member.entityId, surfaceId: props.surfaceId })),
      summary ? null : createElement('span', { key: 'label' }, member.label || member.entityId),
      summary ? null : createElement('button', { key: 'eject', type: 'button', onClick: () => void eject(member), disabled: busy || !sharedWritable, title: sharedWritable ? undefined : 'Reconnect before ejecting from a shared collection.', 'aria-label': `Eject ${member.label || member.entityId}` }, 'Eject'),
    ]);
  }) ?? []);

  const openManager = () => {
    setMode(expandedHandMode(mode));
    props.onOpenManager?.({ kind, ...(selected ? { collectionId: selected.id } : {}) });
  };
  const closeManager = () => {
    setMode(compactHandMode(mode));
    queueMicrotask(() => managerTriggerRef.current?.focus());
  };
  const handleManagerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); closeManager(); return; }
    if (!docked || event.key !== 'Tab') return;
    const focusable = [...(managerRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])') ?? [])];
    if (focusable.length < 2) return;
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  const toggleDock = () => setMode(docked ? floatingHandMode(mode) : dockedHandMode(mode));
  const resetFloatingGeometry = () => setGeometry(defaultFloatingGeometry());
  const beginFloatingMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (docked) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, pointerX: event.clientX, pointerY: event.clientY, x: floatingGeometry.x, y: floatingGeometry.y };
  };
  const moveFloating = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    setGeometry({ ...floatingGeometry, x: drag.x + event.clientX - drag.pointerX, y: drag.y + event.clientY - drag.pointerY });
  };
  const endFloatingMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    dragRef.current = null;
  };
  const moveFloatingByKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction = event.key === 'ArrowLeft' ? [-1, 0] : event.key === 'ArrowRight' ? [1, 0] : event.key === 'ArrowUp' ? [0, -1] : event.key === 'ArrowDown' ? [0, 1] : null;
    if (!direction) return;
    event.preventDefault(); event.stopPropagation();
    const amount = event.shiftKey ? 24 : 8;
    setGeometry({ ...floatingGeometry, x: floatingGeometry.x + direction[0] * amount, y: floatingGeometry.y + direction[1] * amount });
  };

  const dockSummary = createElement('div', { key: 'dock-summary', className: 'hapa-overcard-hand__dock', 'data-held': held ? 'true' : 'false' }, [
    !docked ? createElement('button', { key: 'move', type: 'button', className: 'hapa-overcard-hand__drag-handle', 'aria-label': 'Move floating Hand', title: 'Drag, or use Arrow keys; Shift+Arrow moves farther', onPointerDown: beginFloatingMove, onPointerMove: moveFloating, onPointerUp: endFloatingMove, onPointerCancel: endFloatingMove, onLostPointerCapture: endFloatingMove, onKeyDown: moveFloatingByKeyboard }, '⠿') : null,
    createElement('div', { key: 'identity', className: 'hapa-overcard-hand__dock-identity' }, [
      createElement('span', { key: 'icon', className: 'hapa-overcard-hand__stack-icon', 'aria-hidden': 'true' }, '▱'),
      createElement('span', { key: 'name' }, selected?.name ?? 'Shared Hand'),
      createElement('strong', { key: 'count', 'aria-label': `${selected?.members.length ?? 0}${capacity === null ? '' : ` of ${capacity}`} cards` }, `${selected?.members.length ?? 0}${capacity === null ? '' : `/${capacity}`}`),
      held ? createElement('em', { key: 'held', role: 'status' }, 'Held') : null,
    ]),
    createElement('div', { key: 'preview', className: 'hapa-overcard-hand__preview', role: 'list', 'aria-label': `${selected?.name ?? 'Collection'} preview` }, [
      ...memberCards(true),
      selected && selected.members.length > 3 ? createElement('span', { key: 'overflow', className: 'hapa-overcard-hand__overflow', 'aria-label': `${selected.members.length - 3} more cards` }, `+${selected.members.length - 3}`) : null,
    ]),
    createElement('span', { key: 'connection', className: 'hapa-overcard-hand__connection', 'data-state': connectionLabel.toLowerCase().replace(/\s+\d+$/, '') }, connectionLabel),
    createElement('div', { key: 'actions', className: 'hapa-overcard-hand__layout' }, [
      createElement('button', { key: 'manage', ref: managerTriggerRef, type: 'button', onClick: openManager, 'aria-expanded': !compact }, 'Manage'),
      !docked ? createElement('button', { key: 'reset', type: 'button', onClick: resetFloatingGeometry }, 'Reset') : null,
      createElement('button', { key: 'dock', type: 'button', onClick: toggleDock, 'aria-pressed': docked }, docked ? 'Detach' : 'Dock'),
    ]),
  ]);

  const manager = createElement('div', {
    key: 'manager', ref: managerRef, className: 'hapa-overcard hapa-overcard-hand__manager', role: docked ? 'dialog' : undefined, 'aria-modal': docked ? 'false' : undefined,
    'aria-label': 'Manage Shared Hand, Decks, Sets, and Library',
    onKeyDown: handleManagerKeyDown,
    ...(docked ? { style: managerPosition(props.dockTarget) } : {}),
  }, [
    createElement('header', { key: 'header', className: 'hapa-overcard-hand__header' }, [
      createElement('div', { key: 'identity' }, [
        createElement('strong', { key: 'name' }, selected?.name ?? 'Shared Hand'),
        createElement('span', { key: 'owner' }, ownerLabel),
      ]),
      createElement('div', { key: 'layout', className: 'hapa-overcard-hand__layout' }, [
        !docked ? createElement('button', { key: 'move', type: 'button', className: 'hapa-overcard-hand__drag-handle', 'aria-label': 'Move floating Hand', onPointerDown: beginFloatingMove, onPointerMove: moveFloating, onPointerUp: endFloatingMove, onPointerCancel: endFloatingMove, onLostPointerCapture: endFloatingMove, onKeyDown: moveFloatingByKeyboard }, 'Move') : null,
        createElement('button', { key: 'library', type: 'button', onClick: () => props.onOpenLibrary?.({ source: 'collection-manager' }) }, 'Library'),
        !docked ? createElement('button', { key: 'reset', type: 'button', onClick: resetFloatingGeometry }, 'Reset position') : null,
        createElement('button', { key: 'close', type: 'button', onClick: closeManager }, docked ? 'Close' : 'Minimize'),
        createElement('button', { key: 'dock', type: 'button', onClick: toggleDock }, docked ? 'Detach' : 'Dock'),
      ]),
    ]),
    createElement('div', { key: 'kinds', className: 'hapa-overcard-hand__kinds', role: 'tablist', 'aria-label': 'Collection type' }, (['hand', 'deck', 'set'] as const).map((candidate) =>
      createElement('button', { key: candidate, type: 'button', role: 'tab', 'aria-selected': kind === candidate, onClick: () => {
        setKind(candidate);
        const first = allCollections.find((item) => item.kind === candidate);
        props.onOpenManager?.({ kind: candidate, ...(first ? { collectionId: first.id } : {}) });
      } }, `${candidate[0].toUpperCase()}${candidate.slice(1)} (${allCollections.filter((item) => item.kind === candidate).length})`))),
    visible.length
      ? createElement('label', { key: 'switcher', className: 'hapa-overcard-hand__switcher' }, [
          createElement('span', { key: 'label' }, 'Owner / collection'),
          createElement('select', { key: 'select', value: selected?.id ?? '', disabled: !sharedWritable, title: sharedWritable ? undefined : 'Reconnect before changing the active shared collection.', onChange: (event) => void switchCollection((event.currentTarget as HTMLSelectElement).value) }, visible.map((collection) =>
            createElement('option', { key: collection.id, value: collection.id }, `${collection.owner.kind === 'operator' ? 'Personal' : 'Avatar'} · ${collection.name}`))),
        ])
      : createElement('button', { key: 'create', type: 'button', onClick: () => void createPersonalHand(), disabled: busy || kind !== 'hand' || !sharedWritable, title: sharedWritable ? undefined : 'Reconnect before creating a shared Hand.' }, kind === 'hand' ? 'Create Personal Hand' : `No ${kind}s available`),
    kind === 'hand' && visible.length > 0 && !collections.collections[`operator:${props.operatorId}:personal-hand`]
      ? createElement('button', { key: 'create-personal', type: 'button', onClick: () => void createPersonalHand(), disabled: busy || !sharedWritable, title: sharedWritable ? undefined : 'Reconnect before creating a shared Hand.' }, 'Create Personal Hand')
      : null,
    !sharedWritable ? createElement('p', { key: 'offline-policy', className: 'hapa-overcard-hand__offline-policy' }, 'Shared changes are disabled while offline. Reconnect to Create, Put, Eject, switch active Hand, or Undo; nothing is silently queued.') : null,
    held ? createElement('div', { key: 'held', className: 'hapa-overcard-hand__held', role: 'status' }, [
      createElement('span', { key: 'origin' }, `Holding ${held.entity.label || held.entity.entityId} · from ${held.originCollectionId || 'catalog'}`),
      createElement('button', { key: 'put', type: 'button', disabled: busy || !sharedWritable || !selected || held.originCollectionId === selected?.id, onClick: () => void putHeldInSelected() }, 'Put in selected'),
      createElement('button', { key: 'cancel', type: 'button', onClick: () => setHeld(null) }, 'Cancel'),
    ]) : null,
    createElement('div', { key: 'members', className: 'hapa-overcard-hand__members', role: 'list', 'aria-label': selected?.name ?? 'Collection members' }, memberCards(false)),
    createElement('footer', { key: 'footer', className: 'hapa-overcard-hand__footer' }, [
      createElement('span', { key: 'capacity', 'data-state': capacity !== null && selected && selected.members.length >= capacity ? 'full' : 'available' }, selected ? `${selected.members.length}${capacity === null ? '' : ` / ${capacity}`}` : '0'),
      createElement('button', { key: 'undo', type: 'button', onClick: () => void undo(), disabled: busy || !sharedWritable || !lastReceipt }, 'Undo'),
      error ? createElement('span', { key: 'error', role: 'alert' }, error) : null,
    ]),
  ]);

  const floatingStyle = !docked ? { left: floatingGeometry.x, top: floatingGeometry.y, right: 'auto', bottom: 'auto', width: floatingGeometry.width, maxHeight: floatingGeometry.height } : undefined;
  const renderedHand = !compact
    ? createElement('section', { ...sectionProps, ...(floatingStyle ? { style: floatingStyle } : {}), 'data-floating-x': !docked ? floatingGeometry.x : undefined, 'data-floating-y': !docked ? floatingGeometry.y : undefined }, manager)
    : createElement('section', { ...sectionProps, ...(floatingStyle ? { style: floatingStyle } : {}), 'data-floating-x': !docked ? floatingGeometry.x : undefined, 'data-floating-y': !docked ? floatingGeometry.y : undefined }, dockSummary);
  if (!docked) {
    const target = props.portalTarget ?? (typeof document === 'undefined' ? null : document.body);
    if (!target) return renderedHand;
    return createElement(Fragment, null, [
      createElement('div', { key: 'floating-return', className: 'hapa-overcard hapa-overcard-hand-return', role: 'status' }, [
        createElement('span', { key: 'label' }, 'Hand floating'),
        createElement('button', { key: 'dock', type: 'button', onClick: toggleDock }, 'Dock'),
      ]),
      createPortal(renderedHand, target, 'overcard-floating-hand'),
    ]);
  }
  if (!compact) {
    const target = props.portalTarget ?? (typeof document === 'undefined' ? null : document.body);
    return createElement('section', sectionProps, [dockSummary, target ? createPortal(manager, target) : manager]);
  }
  return renderedHand;
}

function memberDomId(surfaceId: string, entity: EntityRef) {
  return `overcard-member-${surfaceId}-${entity.sourceSystem}-${entity.entityType}-${entity.entityId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}

function managerPosition(target?: HTMLElement | null) {
  if (!target || typeof window === 'undefined') return undefined;
  const rect = target.getBoundingClientRect();
  const width = Math.min(720, Math.max(280, window.innerWidth - 16));
  return { top: Math.max(8, rect.bottom + 8), left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), width };
}

function defaultFloatingGeometry(): OvercardFloatingGeometry {
  const viewportWidth = typeof window === 'undefined' ? 1440 : window.innerWidth;
  const viewportHeight = typeof window === 'undefined' ? 900 : window.innerHeight;
  const width = Math.min(520, Math.max(280, viewportWidth - 16));
  const height = Math.min(520, Math.max(120, viewportHeight - 96));
  return clampHandFloatingGeometry({ x: viewportWidth - width - 16, y: Math.max(16, Math.round(viewportHeight * 0.16)), width, height, viewportWidth, viewportHeight }, { width: viewportWidth, height: viewportHeight });
}
