import { PROTOCOL, SCHEMAS, validateNodeAdapterManifest, type CapabilityEnvelope, type NodeAdapterManifest } from './contracts';
import { OVERCARD_PACKAGE_VERSION } from './version';

export interface CapabilityObservation {
  installed: boolean;
  running: boolean;
  compatible: boolean;
  discoveredVia?: readonly ('http' | 'electron' | 'p2p' | 'ui')[];
  trustGrant?: { granted: boolean; nodeId: string; grantId: string };
  authorizationGrant?: { granted: boolean; nodeId: string; grantId: string; permissions?: readonly string[] };
}

export function negotiateCapabilities(manifest: NodeAdapterManifest, observation: CapabilityObservation): CapabilityEnvelope {
  const validation = validateNodeAdapterManifest(manifest);
  if (!validation.ok) throw new TypeError(`Invalid node adapter manifest: ${JSON.stringify(validation.issues)}`);
  const trustGrant = observation.trustGrant?.granted === true && observation.trustGrant.nodeId === manifest.nodeId;
  const authorizationGrant = observation.authorizationGrant?.granted === true && observation.authorizationGrant.nodeId === manifest.nodeId;
  const reasons = [...manifest.capabilities.reasons];
  const discovered = observation.discoveredVia ?? [];
  if (discovered.length) reasons.push(`Discovered via ${[...discovered].sort().join(', ')}; discovery grants no authority.`);
  if (!observation.installed) reasons.push('Canonical package is not installed.');
  if (!observation.running) reasons.push('Adapter runtime is not running.');
  if (!observation.compatible) reasons.push('No compatible protocol/schema intersection was found.');
  if (!trustGrant) reasons.push('No explicit trust grant is active for this node.');
  if (!authorizationGrant) reasons.push('No explicit authorization grant is active for this node.');
  return {
    schema: SCHEMAS.capabilityEnvelope,
    protocol: PROTOCOL,
    packageVersion: manifest.packageVersion,
    nodeId: manifest.nodeId,
    installed: observation.installed,
    running: observation.running,
    trusted: trustGrant,
    compatible: observation.compatible,
    authorized: trustGrant && authorizationGrant,
    schemas: [...manifest.schemaVersions],
    renderers: manifest.renderers.map((renderer) => renderer.id),
    hostTargets: manifest.hostTargets,
    processes: manifest.processAdapters.map((adapter) => adapter.processId),
    reasons: [...new Set(reasons)],
  };
}

export function createStaticCapabilityEnvelope(nodeId: string, packageVersion = OVERCARD_PACKAGE_VERSION): CapabilityEnvelope {
  return {
    schema: SCHEMAS.capabilityEnvelope,
    protocol: PROTOCOL,
    packageVersion,
    nodeId,
    installed: true,
    running: false,
    trusted: false,
    compatible: true,
    authorized: false,
    schemas: Object.values(SCHEMAS),
    renderers: [],
    hostTargets: [],
    processes: [],
    reasons: ['Static installation metadata grants neither trust nor authorization.'],
  };
}
