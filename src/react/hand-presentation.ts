export const HAND_PRESENTATION_SCHEMA = 'hapa.overcard-hand-presentation.v1' as const;

export type OvercardHandPresentationMode =
  | 'docked-minified'
  | 'docked-manager-open'
  | 'floating-compact'
  | 'floating-expanded';

export type OvercardCollectionManagerIntent = {
  kind: 'hand' | 'deck' | 'set';
  collectionId?: string;
};

export type OvercardLibraryIntent = {
  entityKey?: string;
  source: 'hand-header' | 'collection-manager';
};

export type OvercardFloatingGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
};

export type OvercardHandPresentationPreference = {
  schema: typeof HAND_PRESENTATION_SCHEMA;
  surfaceId: string;
  operatorId: string;
  mode: OvercardHandPresentationMode;
  geometry?: OvercardFloatingGeometry;
};

export interface OvercardPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function handPresentationPreferenceKey(surfaceId: string, operatorId: string) {
  return `hapa.overcard.hand-presentation.v1:${safe(surfaceId)}:${safe(operatorId)}`;
}

export function resolveInitialHandPresentationMode(input: {
  defaultPresentationMode?: OvercardHandPresentationMode;
  defaultDocked?: boolean;
  defaultCompact?: boolean;
} = {}): OvercardHandPresentationMode {
  if (isMode(input.defaultPresentationMode)) return input.defaultPresentationMode;
  if (input.defaultDocked === undefined && input.defaultCompact === undefined) return 'docked-minified';
  const docked = input.defaultDocked ?? true;
  const compact = input.defaultCompact ?? false;
  if (docked) return compact ? 'docked-minified' : 'docked-manager-open';
  return compact ? 'floating-compact' : 'floating-expanded';
}

export function loadHandPresentationPreference(
  storage: OvercardPreferenceStorage | undefined,
  surfaceId: string,
  operatorId: string,
  fallback: OvercardHandPresentationMode = 'docked-minified',
): OvercardHandPresentationPreference {
  const base: OvercardHandPresentationPreference = { schema: HAND_PRESENTATION_SCHEMA, surfaceId, operatorId, mode: fallback };
  if (!storage) return base;
  try {
    const raw = storage.getItem(handPresentationPreferenceKey(surfaceId, operatorId));
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<OvercardHandPresentationPreference>;
    if (parsed.schema !== HAND_PRESENTATION_SCHEMA || parsed.surfaceId !== surfaceId || parsed.operatorId !== operatorId || !isMode(parsed.mode)) return base;
    return { ...base, mode: parsed.mode, ...(isGeometry(parsed.geometry) ? { geometry: parsed.geometry } : {}) };
  } catch {
    return base;
  }
}

export function saveHandPresentationPreference(storage: OvercardPreferenceStorage | undefined, preference: OvercardHandPresentationPreference) {
  if (!storage) return;
  storage.setItem(handPresentationPreferenceKey(preference.surfaceId, preference.operatorId), JSON.stringify(preference));
}

export function clampHandFloatingGeometry(
  geometry: OvercardFloatingGeometry,
  viewport: { width: number; height: number },
  options: { margin?: number; visibleTitleBar?: number; minWidth?: number; minHeight?: number } = {},
): OvercardFloatingGeometry {
  const margin = finitePositive(options.margin, 8);
  const visibleTitleBar = finitePositive(options.visibleTitleBar, 44);
  const minWidth = finitePositive(options.minWidth, 280);
  const minHeight = finitePositive(options.minHeight, 120);
  const viewportWidth = Math.max(1, finitePositive(viewport.width, geometry.viewportWidth));
  const viewportHeight = Math.max(1, finitePositive(viewport.height, geometry.viewportHeight));
  const width = Math.min(viewportWidth - margin * 2, Math.max(minWidth, finitePositive(geometry.width, minWidth)));
  const height = Math.min(viewportHeight - margin * 2, Math.max(minHeight, finitePositive(geometry.height, minHeight)));
  const minX = margin - Math.max(0, width - visibleTitleBar);
  const maxX = viewportWidth - margin - visibleTitleBar;
  const minY = margin;
  const maxY = viewportHeight - margin - visibleTitleBar;
  return {
    x: clamp(finite(geometry.x, margin), minX, Math.max(minX, maxX)),
    y: clamp(finite(geometry.y, margin), minY, Math.max(minY, maxY)),
    width,
    height,
    viewportWidth,
    viewportHeight,
  };
}

export function isDockedHandMode(mode: OvercardHandPresentationMode) { return mode.startsWith('docked-'); }
export function isCompactHandMode(mode: OvercardHandPresentationMode) { return mode.endsWith('-minified') || mode.endsWith('-compact'); }
export function expandedHandMode(mode: OvercardHandPresentationMode): OvercardHandPresentationMode { return isDockedHandMode(mode) ? 'docked-manager-open' : 'floating-expanded'; }
export function compactHandMode(mode: OvercardHandPresentationMode): OvercardHandPresentationMode { return isDockedHandMode(mode) ? 'docked-minified' : 'floating-compact'; }
export function floatingHandMode(mode: OvercardHandPresentationMode): OvercardHandPresentationMode { return isCompactHandMode(mode) ? 'floating-compact' : 'floating-expanded'; }
export function dockedHandMode(mode: OvercardHandPresentationMode): OvercardHandPresentationMode { return isCompactHandMode(mode) ? 'docked-minified' : 'docked-manager-open'; }

function isMode(value: unknown): value is OvercardHandPresentationMode {
  return ['docked-minified', 'docked-manager-open', 'floating-compact', 'floating-expanded'].includes(String(value));
}
function isGeometry(value: unknown): value is OvercardFloatingGeometry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return ['x', 'y', 'width', 'height', 'viewportWidth', 'viewportHeight'].every((key) => Number.isFinite(Number((value as Record<string, unknown>)[key])));
}
function safe(value: string) { return encodeURIComponent(String(value || 'unknown')).replace(/%/g, '_'); }
function finite(value: number, fallback: number) { return Number.isFinite(value) ? value : fallback; }
function finitePositive(value: number | undefined, fallback: number) { return Number.isFinite(value) && Number(value) > 0 ? Number(value) : fallback; }
function clamp(value: number, min: number, max: number) { return Math.min(max, Math.max(min, value)); }
