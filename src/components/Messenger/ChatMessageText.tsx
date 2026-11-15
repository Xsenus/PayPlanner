import type { ReactNode } from 'react';

type ChatMentionPerson = { name: string };

type ChatTextOptions<T extends ChatMentionPerson> = {
  peopleById?: ReadonlyMap<number, T>;
  onOpenTask?: (taskId: number) => void;
  onOpenPerson?: (person: T) => void;
  hideUnknownMentionId?: boolean;
};

function renderInlineFormattedText<T extends ChatMentionPerson>(text: string, { peopleById, onOpenTask, onOpenPerson, hideUnknownMentionId }: ChatTextOptions<T>): ReactNode {
  const mentions = text.split(/(@\[\d+\]|@\d+\b)/g);
  return mentions.map((part, partIndex) => {
    const mention = /^@(?:\[(\d+)\]|(\d+))$/.exec(part);
    if (mention) {
      const id = mention[1] || mention[2];
      const person = peopleById?.get(Number(id));
      if (!person) {
        return <span key={partIndex} className="rounded bg-slate-100 px-1 text-slate-600">
          {hideUnknownMentionId ? '@участник' : `@участник #${id}`}
        </span>;
      }
      const className = 'rounded bg-blue-100 px-1 font-semibold text-blue-800';
      return onOpenPerson
        ? <button key={partIndex} type="button" onClick={() => onOpenPerson(person)}
            className={`${className} underline-offset-2 hover:underline`} title={`Открыть профиль: ${person.name}`}>@{person.name}</button>
        : <span key={partIndex} className={className}>@{person.name}</span>;
    }
    return <span key={partIndex}>{renderPlainFormattedText(part, onOpenTask)}</span>;
  });
}

function parseListItem(line: string) {
  const bullet = /^ {0,3}[-*] +(.+)$/.exec(line);
  if (bullet) return { kind: 'bullet' as const, text: bullet[1], start: 1 };
  const numbered = /^ {0,3}(\d{1,6})[.)] +(.+)$/.exec(line);
  if (numbered) return { kind: 'numbered' as const, text: numbered[2], start: Number(numbered[1]) };
  return null;
}

export function ChatMessageText<T extends ChatMentionPerson>({ text, ...options }: ChatTextOptions<T> & { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const firstItem = parseListItem(lines[index]);
    if (firstItem) {
      const startIndex = index;
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = parseListItem(lines[index]);
        if (!item || item.kind !== firstItem.kind) break;
        if (item.kind === 'numbered' && item.start !== firstItem.start + items.length) break;
        items.push(<li key={index}>{renderInlineFormattedText(item.text, options)}</li>);
        index += 1;
      }
      blocks.push(firstItem.kind === 'bullet'
        ? <ul key={startIndex} className="my-1 list-disc space-y-0.5 pl-5">{items}</ul>
        : <ol key={startIndex} start={firstItem.start} className="my-1 list-decimal space-y-0.5 pl-5">{items}</ol>);
      continue;
    }
    const line = lines[index];
    const hasNextPlainLine = index < lines.length - 1 && !parseListItem(lines[index + 1]);
    blocks.push(<span key={index}>{renderInlineFormattedText(line, options)}{hasNextPlainLine || !line ? <br /> : null}</span>);
    index += 1;
  }
  return <>{blocks}</>;
}

function renderPlainFormattedText(text: string, onOpenTask?: (taskId: number) => void): ReactNode {
  const tokens = text.split(/(https?:\/\/[^\s]+|№\s*\d+\b|#\d+\b|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return tokens.map((token, index) => {
    if (/^https?:\/\//.test(token)) return <a key={index} href={token} target="_blank" rel="noreferrer" className="underline">{token}</a>;
    if (onOpenTask && /^(?:№\s*|#)\d+$/.test(token)) {
      const taskId = Number(token.match(/\d+/)?.[0]);
      return <button key={index} type="button" onClick={() => onOpenTask(taskId)} className="font-semibold underline underline-offset-2" title={`Открыть задачу №${taskId}`}>{token}</button>;
    }
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('`') && token.endsWith('`')) return <code key={index} className="rounded bg-slate-900/10 px-1 py-0.5">{token.slice(1, -1)}</code>;
    if (token.startsWith('*') && token.endsWith('*')) return <em key={index}>{token.slice(1, -1)}</em>;
    return token;
  });
}
