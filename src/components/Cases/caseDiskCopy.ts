import { ApiHttpFailure, type YandexDiskOperationResultDto } from '../../services/api';

export const CHANGED_DISK_SUBFOLDER_MESSAGE = 'Подпапка дела изменилась. Выберите папку заново.';

export function isChangedCaseDiskSubfolder(error: unknown): boolean {
  return error instanceof ApiHttpFailure && error.status === 409 && typeof error.details === 'object'
    && error.details !== null && 'code' in error.details && error.details.code === 'case-disk-folder-selection-changed';
}

export const DIFFERENT_DISK_FILE_MESSAGE =
  'В папке уже есть одноимённый файл с другим содержимым. Выберите другую папку для копии.';

export function hasDifferentCaseDiskFile(result: YandexDiskOperationResultDto | null | undefined): boolean {
  return result?.success === false && result.path === '' && result.verificationStatus === 'different';
}

export function confirmedCaseDiskCopyPath(
  result: YandexDiskOperationResultDto | null | undefined,
  folder: string,
  fileName: string,
): string | null {
  if (!fileName || fileName.trim() !== fileName || fileName === '.' || fileName === '..' || /[/\\:]/.test(fileName)) {
    return null;
  }
  const expected = folder ? `${folder}/${fileName}` : fileName;
  return result?.success === true && result.path === expected && result.verificationStatus !== 'different' ? expected : null;
}
