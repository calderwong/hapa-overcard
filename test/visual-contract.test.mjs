import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { createCollectionLedger, createPlacementLedger } from '../dist/core/index.js';
import { OvercardHand, OvercardHostSlots, OvercardProvider, OvercardSpatialSurface } from '../dist/react/index.js';
import { createTestEntity, InMemoryOvercardAdapter } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const at = '2026-07-11T18:00:00.000Z';
const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
const card = createTestEntity({ entityType: 'card', entityId: 'truth', label: 'Truth' });
const provenance = { source: 'visual-contract', actor: 'qa', createdAt: at, traceId: 'visual-contract' };

test('shared visual contract renders Hand, CSS overlay slots, and spatial/Three projection states without color-only meaning', async () => {
  const hand = { schema: 'hapa.entity-collection.v2', id: 'operator:qa:personal-hand', sourceSystem: 'hapa-overcard', owner: { kind: 'operator', id: 'qa' }, kind: 'hand', name: 'QA Hand', members: [red, card], capacity: 9, visibility: 'private', revision: 1, updatedAt: at, activeForSurfaces: ['visual-qa'] };
  const placement = { schema: 'hapa.placement.v2', id: 'red-menu', entity: red, operation: 'stage', origin: null, destination: { surfaceId: 'hell-week', zoneId: 'host-slots', slotId: 'manager:0', nodeId: 'builder', pose: { x: 24, y: -12, z: 8, scale: 1 } }, status: 'staged', revision: 1, updatedAt: at, updatedBy: 'qa', provenance };
  const attachment = { schema: 'hapa.attachment.v1', id: 'red-attachment', entity: red, host: { nodeId: 'builder', hostId: 'hell-week', processId: 'hell-week', socketId: 'manager' }, mode: 'responsibility', status: 'staged', placementId: placement.id, revision: 1, createdAt: at, createdBy: 'qa', updatedAt: at, provenance };
  const formation = { schema: 'hapa.formation.v2', id: 'red-team', name: 'Red Team', revision: 1, author: red, createdAt: at, updatedAt: at, status: 'draft', members: [{ entity: red, role: 'manager', pose: { x: 24, y: -12, z: 8, scale: 1 } }], groups: [], bindings: [], projections: { css: { renderer: 'overcard-css-overlay' }, tarot: { renderer: 'avatar-builder-tarot-3d' } } };
  const snapshot = { revision: 1, collections: createCollectionLedger([hand]), placement: createPlacementLedger({ placements: [placement], attachments: [attachment] }), formations: { [formation.id]: formation } };
  const adapter = new InMemoryOvercardAdapter(snapshot);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: snapshot }, createElement('main', null,
    createElement(OvercardHand, { surfaceId: 'visual-qa', operatorId: 'qa', defaultPresentationMode: 'docked-manager-open' }),
    createElement(OvercardHostSlots, { target: { id: 'hell-week', nodeId: 'builder', hostId: 'hell-week', processId: 'hell-week', label: 'Hell Week', accepts: ['avatar'] }, slots: [{ id: 'manager', label: 'Manager', accepts: ['avatar'], capacity: 1, effect: 'authority' }], actor: 'qa', runtime: { health: 'degraded', fallback: 'process default' } }),
    createElement(OvercardSpatialSurface, { surfaceId: 'hell-week', actor: 'qa', label: 'Tarot semantic 3D surface' }),
  ))); await Promise.resolve(); await Promise.resolve(); });

  const visual = {
    hand: {
      classes: renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' }).props.className,
      activeDescendant: renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' }).props['aria-activedescendant'],
      keyboardActions: ['Pick up Red', 'Eject Red'].map((label) => renderer.root.findByProps({ 'aria-label': 'Manage Shared Hand, Decks, Sets, and Library' }).findByProps({ 'aria-label': label }).type),
    },
    slot: {
      health: renderer.root.findByProps({ 'aria-label': 'Hell Week attachments' }).props['data-health'],
      status: renderer.root.findByProps({ 'data-attachment-status': 'staged' }).props['data-attachment-status'],
      mode: renderer.root.findByProps({ 'data-attachment-status': 'staged' }).props['data-attachment-mode'],
      recovery: renderer.root.findByProps({ children: 'Detach + return' }).type,
    },
    spatial: {
      label: renderer.root.findByProps({ 'aria-label': 'Tarot semantic 3D surface' }).type,
      transform: renderer.root.findByProps({ 'aria-label': 'Red; position 24, -12, depth 8' }).props.style.transform,
      recovery: renderer.root.findByProps({ children: 'Recover all' }).type,
      formation: renderer.root.findByProps({ children: 'Red Team' }).type,
    },
  };
  assert.deepEqual(visual, {
    hand: { classes: 'hapa-overcard hapa-overcard-hand is-docked', activeDescendant: 'overcard-member-visual-qa-hapa-overcard-testing-avatar-red', keyboardActions: ['button', 'button'] },
    slot: { health: 'degraded', status: 'staged', mode: 'responsibility', recovery: 'button' },
    spatial: { label: 'section', transform: 'translate3d(24px, -12px, 8px) scale(1)', recovery: 'button', formation: 'button' },
  });
  await act(async () => renderer.unmount());
});
