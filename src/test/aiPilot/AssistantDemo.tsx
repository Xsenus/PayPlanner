import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, BookOpen, Check, ChevronDown, Copy, FileText, FolderOpen, LockKeyhole, RotateCcw,
  Search, ShieldCheck, ThumbsDown, ThumbsUp,
} from 'lucide-react';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import {
  isPilotResultCurrent, pilotCases, PILOT_EXAMPLES, PILOT_LIMITS, PILOT_PROFILES, searchPilot,
  type PilotProfileId, type PilotResult, type PilotScope,
} from './localSearch';

type Ports = {
  search?: typeof searchPilot;
  copy?: (text: string) => Promise<void>;
};

const copyText = (text: string) => navigator.clipboard.writeText(text);

export function AssistantDemo(props: Ports) {
  const [scope, setScope] = useState<PilotScope>({
    profileId: 'lawyer', caseId: 'alpha-01', revision: 1, access: true, sessionId: 'demo-1',
  });
  const turn = useRef(1);
  function changeScope(change: Partial<PilotScope>) {
    turn.current += 1;
    setScope({ ...scope, ...change, sessionId: `demo-${turn.current}` });
  }

  return (
    <main className="pilot">
      <header className="masthead">
        <div className="brand"><BookOpen aria-hidden="true" /> PayPlanner <span>Учебная версия</span></div>
        <button className="link" onClick={() => changeScope({})}><RotateCcw aria-hidden="true" />Новый сеанс</button>
      </header>
      <div className="intro">
        <h1>Поиск по материалам дела</h1>
        <p>Демонстрация на вымышленных документах. Поиск по готовым вопросам и ключевым словам. Модель и CRM не подключены.</p>
      </div>
      <div className="layout">
        <aside aria-label="Условия проверки">
          <h2><ShieldCheck aria-hidden="true" /> Условия проверки</h2>
          <label>Профиль
            <select value={scope.profileId} onChange={event => {
              const profileId = event.target.value as PilotProfileId;
              changeScope({ profileId, caseId: pilotCases(profileId)[0].id });
            }}>
              {PILOT_PROFILES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Учебное дело
            <select value={scope.caseId} disabled={!scope.access} onChange={event => changeScope({ caseId: event.target.value })}>
              {pilotCases(scope.profileId).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Версия источника
            <select value={scope.revision} disabled={!scope.access}
              onChange={event => changeScope({ revision: event.target.value === '2' ? 2 : 1 })}>
              <option value="1">1 · Первоначальная</option>
              <option value="2">2 · Обновлённая</option>
            </select>
          </label>
          <label className="access">
            <input type="checkbox" checked={scope.access} onChange={event => changeScope({ access: event.target.checked })} />
            Доступ к делу
          </label>
          <p className="aside-note">Попробуйте один вопрос в двух профилях. При смене условий вопрос и ответ очищаются.</p>
        </aside>
        {scope.access ? <Consultation key={scope.sessionId} scope={scope} {...props} /> : (
          <section className="desk locked" role="status">
            <LockKeyhole aria-hidden="true" /><h2>Доступ к делу отозван</h2>
            <p>Поиск отключён. Верните доступ для нового запроса.</p>
          </section>
        )}
      </div>
      <footer>Сведения и оценки хранятся только на этой странице до смены условий или закрытия вкладки. Используйте только учебные вопросы.</footer>
    </main>
  );
}

function Consultation({ scope, search = searchPilot, copy = copyText }: Ports & { scope: PilotScope }) {
  const [expanded, setExpanded] = useState(true);
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<PilotResult | null>(null);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState('');
  const [feedback, setFeedback] = useState<'yes' | 'no' | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const active = useRef<AbortController | null>(null);
  const questionField = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  function clearResponse() {
    active.current?.abort();
    active.current = null;
    setResult(null);
    setPending(false);
    setIssue('');
    setFeedback(null);
    setCopyState('idle');
  }

  function edit(value: string) {
    clearResponse();
    setQuestion(value);
  }

  const invalid = !question.trim() || question.length > PILOT_LIMITS.question;
  const answer = result && isPilotResultCurrent(result, scope, question) ? result : null;

  async function run() {
    if (invalid || pending || active.current) return;
    clearResponse();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      const next = await awaitAbortableRequest(controller, signal => search(scope, question, signal),
        5000, 'Время ожидания истекло.');
      if (active.current !== controller) return;
      if (isPilotResultCurrent(next, scope, question)) setResult(next);
      else setIssue('Не удалось сверить ответ с материалами дела.');
    } catch {
      if (active.current === controller) setIssue(controller.signal.aborted
        ? 'Время ожидания истекло. Запрос остановлен.' : 'Поиск прервался. Попробуйте ещё раз.');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  async function copyDraft() {
    if (active.current || answer?.status !== 'found' || !isPilotResultCurrent(answer, scope, question)) return;
    const operation = new AbortController();
    active.current = operation;
    setCopyState('copying');
    try {
      await copy(answer.draft);
      if (active.current === operation) setCopyState('copied');
    } catch {
      if (active.current === operation) setCopyState('failed');
    } finally {
      if (active.current === operation) active.current = null;
    }
  }

  return (
    <div className="desk">
      <div className="desk-title">
        <h2><FolderOpen aria-hidden="true" /> Консультация</h2>
        <button className="link" aria-expanded={expanded} aria-controls="pilot-content" onClick={() => {
          if (expanded && active.current) clearResponse();
          setExpanded(value => !value);
        }}>{expanded ? 'Свернуть' : 'Развернуть'}<ChevronDown aria-hidden="true" /></button>
      </div>
      <div id="pilot-content" hidden={!expanded}>
        <form onSubmit={event => { event.preventDefault(); void run(); }}>
          <label htmlFor="pilot-question">Вопрос по делу</label>
          <textarea id="pilot-question" ref={questionField} rows={3} autoComplete="off" spellCheck={false}
            value={question} onChange={event => edit(event.target.value)}
            maxLength={PILOT_LIMITS.question} placeholder="Например, когда встреча?" />
          <div className="actions">
            <span className="muted">{question.length} из {PILOT_LIMITS.question}</span>
            {pending ? (
              <button type="button" onClick={() => { clearResponse(); setIssue('Поиск отменён.'); }}>Отменить</button>
            ) : (
              <button type="submit" className="primary" disabled={invalid || copyState === 'copying'}>
                <Search aria-hidden="true" />{issue ? 'Повторить' : 'Найти ответ'}
              </button>
            )}
          </div>
          {!answer && !issue && !pending && (
            <div className="examples">
              <h3>Примеры вопросов</h3>
              {PILOT_EXAMPLES.map(value => (
                <button key={value} type="button" onClick={() => {
                  edit(value);
                  questionField.current?.focus();
                }}>{value}<ArrowUpRight aria-hidden="true" /></button>
              ))}
            </div>
          )}
        </form>
        {issue && <p className="issue" role="alert">{issue}</p>}
        {pending && <p role="status">Ищем совпадения…</p>}
        {answer && answer.status !== 'found' && <p className="notice" role="status">{answer.message}</p>}
        {answer?.status === 'found' && <>
          <section className="draft" aria-label="Черновик ответа">
            <div className="result-title">
              <h2>Черновик ответа</h2>
              <span className="match">{answer.match === 'exact' ? 'Точное совпадение' : 'Частичное совпадение'}</span>
            </div>
            <p className="quote">{answer.draft}</p>
            <p className="muted">{answer.message}</p>
            <div className="actions">
              <button onClick={() => void copyDraft()} disabled={copyState === 'copying'}>
                {copyState === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}Скопировать черновик
              </button>
              <div className="feedback">
                <button aria-pressed={feedback === 'yes'} onClick={() => setFeedback('yes')}><ThumbsUp aria-hidden="true" />Полезно</button>
                <button aria-pressed={feedback === 'no'} onClick={() => setFeedback('no')}><ThumbsDown aria-hidden="true" />Не помогло</button>
              </div>
            </div>
            {copyState === 'copied' && <p role="status">Черновик скопирован.</p>}
            {copyState === 'failed' && <p role="alert">Буфер обмена недоступен. Выделите нужный текст и скопируйте вручную.</p>}
          </section>
          <section className="sources" aria-label="Источники">
            <h2>Источники</h2>
            {answer.sources.map(source => (
              <article key={`${source.id}:${source.fragmentId}`}>
                <h3><FileText aria-hidden="true" />{source.title}</h3>
                <span className="muted">{source.id} · Фрагмент {source.fragmentId} · Версия {source.version}</span>
                <blockquote>{source.excerpt}</blockquote>
              </article>
            ))}
          </section>
        </>}
      </div>
    </div>
  );
}
