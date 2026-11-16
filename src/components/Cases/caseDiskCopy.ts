import { ApiHttpFailure, apiService, type YandexDiskOperationResultDto } from '../../services/api';

export type CaseDiskCopyDestination = { version: string; folder: string; folderVersion?: string };

export const CHANGED_DISK_SUBFOLDER_MESSAGE = 'Подпапка дела изменилась. Выберите папку заново.';
export const UNCONFIRMED_DISK_BINDING_MESSAGE = 'Не удалось подтвердить доступ к прежней папке дела. Повторите проверку привязки.';

export function invalidatesCaseDiskBinding(error: unknown): boolean {
  return error instanceof ApiHttpFailure && [401, 403, 412].includes(error.status);
}

export async function confirmsCaseDiskBinding(caseId: number, version: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const folder = await apiService.getCaseDiskFolder(caseId, signal);
    return folder?.linked === true && folder.version === version;
  } catch {
    return false;
  }
}

export function isChangedCaseDiskSubfolder(error: unknown): boolean {
  return error instanceof ApiHttpFailure && error.status === 409 && typeof error.details === 'object'
    && error.details !== null && 'code' in error.details && error.details.code === 'case-disk-folder-selection-changed';
}

export function isChangedCaseDiskCopyContent(error: unknown): boolean {
  return error instanceof ApiHttpFailure && error.status === 409 && typeof error.details === 'object'
    && error.details !== null && 'code' in error.details && error.details.code === 'case-disk-copy-content-changed';
}

export const DIFFERENT_DISK_FILE_MESSAGE =
  'В папке уже есть одноимённый файл с другим содержимым. Выберите другую папку для копии.';
export const CHANGED_DISK_COPY_CONTENT_MESSAGE =
  'Файл на Диске отличается от исходного документа в CRM.';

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
