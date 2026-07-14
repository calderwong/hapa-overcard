export const OVERCARD_LAYERS = Object.freeze({
  content: 0,
  header: 20,
  routeOverlay: 30,
  floatingUtility: 40,
  handDisclosure: 45,
  toast: 50,
  modal: 60,
  criticalPrompt: 70,
} as const);

export type OvercardLayerName = keyof typeof OVERCARD_LAYERS;

export function overcardLayer(name: OvercardLayerName) { return OVERCARD_LAYERS[name]; }

export const OVERCARD_LAYER_CSS_VARIABLES: Record<OvercardLayerName, string> = Object.freeze({
  content: '--hapa-overcard-layer-content',
  header: '--hapa-overcard-layer-header',
  routeOverlay: '--hapa-overcard-layer-route-overlay',
  floatingUtility: '--hapa-overcard-layer-floating-utility',
  handDisclosure: '--hapa-overcard-layer-hand-disclosure',
  toast: '--hapa-overcard-layer-toast',
  modal: '--hapa-overcard-layer-modal',
  criticalPrompt: '--hapa-overcard-layer-critical-prompt',
});
