import type {
  YealinkContactImportDecisionAction,
  YealinkContactImportDecisionDto,
  YealinkContactImportDetailDto,
  YealinkContactImportResultDto,
} from '../../services/api';

function validId(value?: number | null): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

export function isExisting(detail: YealinkContactImportDetailDto) {
  return detail.action === 'Existing' || detail.action === 'SkippedExisting';
}

function canCreate(detail: YealinkContactImportDetailDto) {
  return detail.action === 'WouldCreateExternal' || detail.action === 'WouldCreate';
}

function hasTarget(detail: YealinkContactImportDetailDto): detail is YealinkContactImportDetailDto & {
  matchedSourceType: 'client' | 'external';
  matchedSourceId: number;
} {
  return (detail.matchedSourceType === 'client' || detail.matchedSourceType === 'external') && validId(detail.matchedSourceId);
}

export function initialYealinkDecisions(preview: YealinkContactImportResultDto) {
  if (preview.dryRun !== true || !Array.isArray(preview.details) || preview.scanned !== preview.details.length) return null;
  const rows = new Set<number>();
  const decisions: Record<number, YealinkContactImportDecisionAction> = {};
  for (const detail of preview.details) {
    const { rowId } = detail;
    if (!validId(rowId) || rowId > preview.scanned || rows.has(rowId)) return null;
    rows.add(rowId);
    if (isExisting(detail)) decisions[rowId] = 'skip';
    else if (canCreate(detail)) decisions[rowId] = 'createExternal';
    // The server supports partial legacy imports. Pin every omitted row to
    // skip so a change to a preceding number cannot turn it into a creation.
    else if (detail.action === 'SkippedNoPhone' || detail.action === 'SkippedDuplicateInFile') decisions[rowId] = 'skip';
    else return null;
  }
  return decisions;
}

export function yealinkDecision(
  detail: YealinkContactImportDetailDto,
  action: YealinkContactImportDecisionAction,
): YealinkContactImportDecisionDto | null {
  const { rowId } = detail;
  if (isExisting(detail)) {
    if (action === 'skip') return { rowId, action };
    if (action === 'updateExisting' && hasTarget(detail)) {
      return { rowId, action, expectedSourceType: detail.matchedSourceType, expectedSourceId: detail.matchedSourceId };
    }
  } else if (canCreate(detail) && (action === 'skip' || action === 'createExternal' || action === 'createClient')) {
    return { rowId, action };
  } else if (action === 'skip' && (detail.action === 'SkippedNoPhone' || detail.action === 'SkippedDuplicateInFile')) {
    return { rowId, action };
  }
  return null;
}

export function canImport(detail: YealinkContactImportDetailDto) {
  return canCreate(detail) || (isExisting(detail) && hasTarget(detail));
}
