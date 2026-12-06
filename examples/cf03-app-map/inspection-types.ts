import type { AppInspectorSourceSpan } from '@victframework/application';

// Separate, local, read-only owner lenses. Never wire source bytes to this UI.
export interface OpenSourceLocation {
  state: 'available';
  name: string;
  location: AppInspectorSourceSpan;
  excerpt?: { line: number; text: string };
  purpose?: { text: string; location: AppInspectorSourceSpan };
}

export interface ScheduleRevision {
  label: string;
  appVersion: string;
  sourceDigest: string;
  schedule: { id: string; revision: string; intervalSeconds: number; windowSeconds: number };
}

export interface RevisionComparison {
  state: 'available';
  saved: ScheduleRevision;
  draft: ScheduleRevision;
  selected: ScheduleRevision & {
    generation: string;
    releaseVersion: string;
    assemblyVersion: string;
  };
}
