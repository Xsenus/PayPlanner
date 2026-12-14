import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { apiService } from '../../services/api';
import type { SecurityMe } from '../../types/securityCenter';
import { card, danger, ErrorBox, field, hint, input, primary, secondary } from './securityUi';
import { type Perform } from './securityData';

type Stage =
  | { step: 'idle' | 'disable' | 'expired' }
  | { step: 'enroll'; secret: string; qrCode?: string }
  | { step: 'codes'; codes: string[] };

export function TwoFactorPanel({ me, onChange, busy, perform, onGuard }: {
  me: SecurityMe; onChange: (enabled: boolean) => void; busy: boolean; perform: Perform; onGuard: (active: boolean) => void;
}) {
  const [stage, setStage] = useState<Stage>({ step: 'idle' });
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState(false);
  const changeStep = (next: Stage) => {
    setStage(next);
    setCode('');
    setInvalid(false);
    onGuard(next.step === 'enroll' || next.step === 'codes' || next.step === 'disable');
  };
  useEffect(() => {
    if (stage.step !== 'enroll') return;
    const timeout = window.setTimeout(() => {
      setStage({ step: 'expired' });
      setCode('');
      setInvalid(false);
      onGuard(false);
    }, 10 * 60_000);
    return () => window.clearTimeout(timeout);
  }, [stage, onGuard]);
  const begin = () => perform({
    run: () => apiService.securityCenter.beginTotp(),
    validate: data => typeof data?.secret === 'string' && /^[A-Z2-7]{32}$/.test(data.secret),
    accept: ({ secret, qrCode }) => changeStep({ step: 'enroll', secret,
      qrCode: typeof qrCode === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(qrCode) ? qrCode : undefined }),
    failure: 'Не удалось начать настройку. Войдите заново и повторите попытку в течение 15 минут.',
  });

  const verify = () => {
    const value = code.trim();
    const sixDigits = /^\d{6}$/.test(value);
    if (!sixDigits && (stage.step !== 'disable' || !/^(?:[\da-f]{4}-){7}[\da-f]{4}$/i.test(value))) {
      setInvalid(true);
      return;
    }
    setCode('');
    setInvalid(false);
    const failure = 'Не удалось подтвердить действие. Проверьте код. Если после входа прошло больше 15 минут, войдите заново.';
    if (stage.step === 'enroll') {
      void perform({
        run: () => apiService.securityCenter.enableTotp(value),
        validate: data => Array.isArray(data?.recoveryCodes) && data.recoveryCodes.length === 10
          && data.recoveryCodes.every(item => typeof item === 'string' && /^(?:[\da-f]{4}-){7}[\da-f]{4}$/i.test(item)),
        accept: data => { changeStep({ step: 'codes', codes: data.recoveryCodes }); onChange(true); },
        failure,
      });
    } else if (stage.step === 'disable' && !me.enforcedTotp) {
      void perform({
        run: () => apiService.securityCenter.disableTotp(value),
        accept: () => { changeStep({ step: 'idle' }); onChange(false); },
        message: 'Двухфакторная защита отключена. Остальные сеансы завершены.',
        failure,
      });
    }
  };

  return <section aria-label="Двухфакторная защита" className={card + ' space-y-3'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold text-slate-900"><ShieldCheck aria-hidden className="h-5 w-5 text-blue-700" /> Двухфакторная защита</h3>
      <span className={`rounded-full px-2 py-1 text-xs font-semibold ${me.totpEnabled ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
        {me.totpEnabled ? 'Включена' : 'Не подключена'}
      </span>
    </div>
    {stage.step === 'codes' ? (
      <div className="space-y-3">
        <p className="text-sm font-semibold text-slate-900">Сохраните резервные коды. Повторно они не показываются.</p>
        <p className={hint}>Каждый код заменяет код из приложения один раз. Храните коды отдельно от устройства. Остальные сеансы завершены.</p>
        <ul aria-label="Резервные коды" className="grid min-w-0 gap-1 rounded-lg bg-slate-50 p-3 font-mono text-xs text-slate-900 xl:grid-cols-2">
          {stage.codes.map(item => <li key={item} className="select-all break-all py-1">{item}</li>)}
        </ul>
        <button type="button" className={primary} onClick={() => changeStep({ step: 'idle' })}>Коды сохранены, скрыть</button>
      </div>
    ) : (
      <>
        <p className={hint}>При входе понадобится одноразовый код из приложения-аутентификатора. Менять защиту можно в течение 15 минут после входа. Изменение завершит остальные сеансы.</p>
        {me.enforcedTotp && <p className="text-sm text-slate-700">Двухфакторную защиту требует администратор.</p>}
        {stage.step === 'expired' && <ErrorBox>Время настройки истекло. Начните заново с новым ключом.</ErrorBox>}
        {(stage.step === 'idle' || stage.step === 'expired') && (!me.totpEnabled
          ? <button type="button" disabled={busy} className={secondary} onClick={() => void begin()}>Настроить защиту</button>
          : !me.enforcedTotp && <button type="button" disabled={busy} className={secondary} onClick={() => changeStep({ step: 'disable' })}>Отключить защиту</button>)}
        {stage.step === 'enroll' && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 p-3">
            {stage.qrCode && <img className="h-44 w-44 rounded-lg bg-white p-1" width={176} height={176} src={stage.qrCode} alt="QR-код подключения приложения" />}
            <div className="min-w-0 flex-1 basis-60 space-y-1 text-sm text-slate-800">
              <p>{stage.qrCode ? 'Отсканируйте QR-код или введите ключ вручную.' : 'Введите ключ в приложение вручную.'}</p>
              <code className="block select-all break-all text-sm font-semibold">{stage.secret}</code>
              <p className={hint}>TOTP · SHA-1 · 6 цифр · 30 секунд. Ключ действует 10 минут. Не передавайте его другим людям.</p>
            </div>
          </div>
        )}
        {(stage.step === 'enroll' || stage.step === 'disable') && (
          <form onSubmit={event => { event.preventDefault(); verify(); }} className="space-y-2" autoComplete="off">
            <label className={field + ' max-w-md'}>
              {stage.step === 'disable' ? 'Код из приложения или резервный код' : 'Код из приложения'}
              <input className={input} type="text" inputMode={stage.step === 'disable' ? 'text' : 'numeric'}
                autoComplete="one-time-code" maxLength={stage.step === 'disable' ? 39 : 6} disabled={busy} value={code}
                aria-invalid={invalid} onChange={event => { setCode(event.target.value); setInvalid(false); }} />
            </label>
            {invalid && <ErrorBox>{stage.step === 'disable' ? 'Введите 6 цифр или резервный код целиком.' : 'Введите все 6 цифр кода.'}</ErrorBox>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy} className={stage.step === 'enroll' ? primary : danger}>{stage.step === 'enroll' ? 'Подключить' : 'Подтвердить отключение'}</button>
              <button type="button" disabled={busy} className={secondary} onClick={() => changeStep({ step: 'idle' })}>Отмена</button>
            </div>
          </form>
        )}
      </>
    )}
  </section>;
}
