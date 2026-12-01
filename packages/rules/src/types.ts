export const ENGINE_PROFILE = 'apple-ios26-default-v1' as const;
export const MAX_ARTIFACT_BYTES = 1_048_576;
export const MAX_MANIFEST_BYTES = 65_536;
export type Channel = 'development' | 'beta' | 'production';

export interface RuleRecord {
  schemaVersion: 1;
  exampleOnly: boolean;
  ruleId: string;
  engineProfile: typeof ENGINE_PROFILE;
  scope: 'global';
  action: 'deny';
  status: 'candidate' | 'verified' | 'retired';
  match: { semantics: 'apple_suburl'; keys: string[] };
  provenance: Array<{
    sourceId: string; sourceUrl: string; sourceRevision: string; contentSha256: string;
    licenseId?: string; attribution?: string;
  }>;
  authorization: {
    status: 'pending' | 'approved' | 'rejected';
    basis: 'pending' | 'self_authored' | 'open_source_license' | 'written_permission';
    evidenceRef?: string; reviewedBy?: string; reviewedAt?: string; licenseId?: string;
  };
  evidence: {
    status: 'pending' | 'passed' | 'failed'; reportRef?: string; lastTestedAt?: string;
    reviewedBy?: string; testedOSVersions?: string[]; notes?: string;
  };
  testedAppRefs: string[];
  fixtures: { mustDeny: string[]; mustAllow: string[] };
  reason: string;
  retirement?: { reason: string; retiredAt: string };
}

export interface Artifact {
  url: string;
  sha256: string;
  bytes: number;
}

export interface ReleaseManifest {
  schemaVersion: 1; exampleOnly: boolean; channel: Channel; sequence: number;
  releaseId: string; engineProfile: typeof ENGINE_PROFILE; datasetHash: string;
  minClientBuild: number; pirDeploymentRef: string;
  pir: { serverOrigin: string; issuerOrigin: string };
  artifacts: { bloom: Artifact; catalog: Artifact };
  issuedAt: string; signingKeyId: string; compilerRevision: string; sourceSnapshotHash: string;
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function channelOf(value: unknown): Channel {
  assert(value === 'development' || value === 'beta' || value === 'production', 'Unknown channel');
  return value;
}
