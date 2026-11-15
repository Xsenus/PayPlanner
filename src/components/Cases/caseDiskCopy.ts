import type { YandexDiskOperationResultDto } from '../../services/api';

export function confirmedCaseDiskCopyPath(
  result: YandexDiskOperationResultDto | null | undefined,
  folder: string,
  fileName: string,
): string | null {
  if (!fileName || fileName.trim() !== fileName || fileName === '.' || fileName === '..' || /[/\\:]/.test(fileName)) {
    return null;
  }
  const expected = folder ? `${folder}/${fileName}` : fileName;
  return result?.success === true && result.path === expected ? expected : null;
}
