// UpsertActRequest.Title and PaymentContext both limit titles to 200 UTF-16 units.
// An invoice description is only a suggestion. Never truncate it or replace a comment.
const ACT_TITLE_LIMIT = 200;

export function suggestedActTitle(description?: string | null, previousTitle?: string | null): string {
  for (const candidate of [description, previousTitle]) {
    const title = candidate?.trim();
    if (title && title.length <= ACT_TITLE_LIMIT) return title;
  }
  return '';
}

export function actTitleError(value: string): string | undefined {
  const length = value.trim().length;
  return length > ACT_TITLE_LIMIT
    ? `Сократите название акта до ${ACT_TITLE_LIMIT} символов. Сейчас ${length}. Подробности можно указать в комментарии.`
    : undefined;
}
