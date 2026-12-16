# PayPlanner

PayPlanner — CRM для работы с клиентами, делами, задачами, договорами, счетами и календарём платежей. Есть поиск, фильтры, справочники, история оплат, аналитика по периодам, переписка и уведомления.

## Карта проекта

| Что нужно | Где начать |
| --- | --- |
| Версия и изменения | `node -p "require('./backend/AppReleases/releases.json')[0].version"` выводит последнюю версию в [журнале](backend/AppReleases/releases.json) без вывода всей истории. API синхронизирует журнал при старте. Установленный SHA сверяйте с выкладкой. Версия npm-пакета служебная. |
| Интерфейс | React 18, TypeScript, Vite 8. Вход через [main.tsx](src/main.tsx) и [App.tsx](src/App.tsx), навигация и правила вкладок в [appRouting.ts](src/appRouting.ts), экраны в [components](src/components). |
| Путь запроса | [Клиент API](src/services/api.ts) и [сеанс](src/contexts/AuthContext.tsx) → [запуск ASP.NET Core](backend/Program.cs) → [контроллеры](backend/Controllers) → [сервисы](backend/Services) → [EF Core](backend/Data). Проверяйте права и на сервере. |
| Вход и сеансы | [Личные настройки и журнал](src/components/Security/), [состояние вкладки](src/components/Auth/sessionSecurity.ts), [API](backend/Controllers/SecurityController.cs), [серверные правила](backend/Services/Security/). См. [границы доступа](#вход-и-сеансы). |
| Данные | PostgreSQL и SQLite. См. [контексты и миграции](#миграции-бд-и-сидирование). До первого запуска проверьте целевую БД и [изоляцию почты](#локальная-почта-и-копия-бд). |
| Проверки | Vitest рядом с модулями, xUnit в [PayPlanner.Api.Tests](backend/PayPlanner.Api.Tests). [Команды по задаче и полный прогон](docs/quality-gates.md), [обязательные задания PR](.github/workflows/pull-request.yml), [выкладка](docs/deploy-runbook.md). |
| В работе | `node scripts/check-active-roadmap-progress.mjs --list` проверяет сводки и показывает статусы по блокам. Откройте нужный блок. [Общий план](docs/payplanner-unified-roadmap-2026-10-14.md) связывает направления. Архивы и датированные отчёты описывают прошлые решения. |

Для нового сеанса прочитайте [правила работы](AGENTS.md), сверьте SHA и локальные изменения, владельца задачи и открытый PR. `node scripts/verification-scope.mjs --brief` покажет затронутые области и проверки для изменений в рабочем каталоге. Для уже сделанных коммитов добавьте `--base <SHA>`. Подробные команды доступны без `--brief`.

## Быстрый старт

Из корня репозитория используйте Node.js 22 и .NET SDK 9, как в [CI](.github/workflows/release-checks.yml). Проверьте [настройки](#переменные-окружения) и подготовьте только изолированную локальную базу. Запуск API применяет миграции, заполняет данные и синхронизирует выпуски. Установите `ConnectionStrings__Default` и `Jwt__Secret` (не менее 32 символов) через локальное хранилище секретов или переменные окружения. Не записывайте действующие значения в Git.

```powershell
npm ci
dotnet restore backend\PayPlanner.Api.sln
$env:BackgroundServices__Enabled = "false"
$env:Email__Enabled = "false"
dotnet run --project backend\PayPlanner.Api.csproj
```

В отдельном терминале укажите адрес локального API. Сверьте порт с выводом запуска.

```powershell
$env:VITE_API_URL = "http://localhost:5080/api"
npm run dev
```



## Переменные окружения

### Frontend (`/`)

Создайте файл `.env` (или `.env.local`) со значениями:

```bash
VITE_API_URL=http://localhost:5080/api
```

> Значения `VITE_*` доступны браузеру. Никогда не помещайте в них секреты.

### Backend (`/backend`)

Реальные секреты не хранятся в `appsettings*.json`. Для локальной разработки используйте `dotnet user-secrets`, для сервера — переменные окружения или secret store. Пример для PostgreSQL через user-secrets:

```bash
cd backend
dotnet user-secrets set "ConnectionStrings:Default" "Host=localhost;Port=5432;Database=payplanner;Username=postgres;Password=<password>"
dotnet user-secrets set "Jwt:Secret" "<at-least-32-random-characters>"
```

Пример серверных переменных окружения для production; отключающие флаги локальной разработки в этот пример не входят:

```bash
ConnectionStrings__Default=Host=localhost;Port=5432;Database=payplanner;Username=postgres;Password=<password>
Jwt__Secret=<at-least-32-random-characters>
DaData__ApiKey=<optional-dadata-api-key>
DaData__Secret=<optional-dadata-secret>
Email__SmtpPassword=<optional-smtp-password>
WebPush__Enabled=true
WebPush__PublicKey=<optional-vapid-public-key>
WebPush__PrivateKey=<optional-vapid-private-key>
WebPush__Subject=mailto:admin@example.com
FileStorage__RootPath=/opt/payplanner/shared/files
Cors__AllowedOrigins__0=https://crm.example.com
```

Обязательные параметры для запуска backend: `ConnectionStrings:Default` и `Jwt:Secret`. `Jwt:Secret` должен быть не короче 32 символов; приложение завершит старт с ошибкой, если секрет не задан. `DaData:*`, `Email:*` и `WebPush:*` нужны только для соответствующих интеграций.
В Development backend оставляет CORS открытым для локальной разработки. В Production внешние origins берутся только из `Cors:AllowedOrigins`; если список пустой, cross-origin запросы не разрешаются, а работа через тот же домен продолжает идти без CORS.

Production TLS/HSTS закреплены в [deploy runbook](docs/deploy-runbook.md): публичный HTTPS, редирект HTTP->HTTPS и заголовок `Strict-Transport-Security` должны обеспечиваться nginx, а backend слушает внутренний HTTP endpoint `127.0.0.1:5080`.
В production `FileStorage__RootPath` должен указывать на постоянный каталог вне директории текущего релиза. Стандартный deploy использует `/opt/payplanner/shared/files`, чтобы вложения задач и документы дел сохранялись между обновлениями приложения.

### Локальная почта и копия БД

Перед каждым локальным, тестовым или предварительным запуском проверьте фактические настройки SMTP из `appsettings`, переменных окружения, user-secrets и БД. Имя окружения `Development` и адреса получателей с доменом `.local` не запрещают отправку через рабочий SMTP. Всегда задавайте `BackgroundServices__Enabled=false` и `Email__Enabled=false`, как в [быстром старте](#быстрый-старт).

После каждого импорта или обновления копии production-БД, **до запуска backend**:

1. Подтвердите, что подключение указывает на отдельную локальную копию. Следующие изменения выполняются только в ней.
2. Установите в `SystemSettings` значение `notifications.email.enabled=false`: сохранённая настройка БД имеет приоритет над `Email__Enabled`. Удалите или замените рабочие SMTP host, username, password и адрес отправителя в настройках БД, конфигурации, окружении и секретах.
3. Отключите почтовых отправителей `NotificationSenders` и очистите их SMTP-конфигурацию. Уберите из повторной отправки локальные записи `NotificationDeliveries` канала `email` со статусами `pending`/`failed`; очистите или отключите другие очереди и фоновые задания, способные отправлять письма.
4. Убедитесь, что исходящая почта отключена либо направлена в локальный почтовый перехватчик без внешней доставки. Пока изоляция не подтверждена, не запускайте backend и сценарии, создающие уведомления, напоминания, согласования или платежи.

## Миграции БД и сидирование

Миграции находятся в отдельном проекте `backend/PayPlanner.Api.Migrations`, а API служит стартовым проектом. Выполняйте команды из корня репозитория и явно выбирайте контекст: `PaymentContext` для SQLite или `PostgreSqlPaymentContext` для PostgreSQL. Имя новой миграции должно описывать изменение; существующую начальную миграцию повторно создавать не нужно.

Пример генерации миграции SQLite:

```bash
dotnet ef migrations add AddExampleField --project backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj --startup-project backend/PayPlanner.Api.csproj --context PaymentContext --output-dir Migrations
```

Для PostgreSQL используйте `--context PostgreSqlPaymentContext --output-dir Migrations/PostgreSql` и задайте `PAYPLANNER_PG_MIGRATIONS_CONNECTION` через локальное хранилище секретов. Для SQLite можно задать `PAYPLANNER_SQLITE_MIGRATIONS_CONNECTION`; оба контекста также используют `ConnectionStrings__Default`. Не применяйте команды обновления к рабочей production-БД для проверки.

Просмотр миграций без подключения к базе:

```bash
dotnet ef migrations list --no-connect --project backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj --startup-project backend/PayPlanner.Api.csproj --context PaymentContext
dotnet ef migrations list --no-connect --project backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj --startup-project backend/PayPlanner.Api.csproj --context PostgreSqlPaymentContext
```

Перед любым локальным запуском выполните [изоляцию почты](#локальная-почта-и-копия-бд). При старте API миграции выбранного провайдера применяются автоматически, затем выполняются первичное наполнение, синхронизация выпусков и обслуживание данных.

- При старте приложения вызывается `SeedDataService.SeedAsync(PaymentContext)` и, если БД пустая (нет клиентов), вносятся тестовые данные.

## Скрипты

### Frontend скрипты

В PowerShell при вызове `npm.ps1` заключайте разделитель `'--'` в кавычки, иначе флаги могут не дойти до скрипта. В Windows также работает `npm.cmd run test:integration -- --help`.

- `npm run dev` — режим разработки
- `npm run build` — прод сборка
- `npm run preview` — предпросмотр прод-сборки
- `npm run lint` — линтинг
- `npm test` — полный набор frontend unit-тестов с ограничением до трёх worker-процессов
- `npm run test:watch` — интерактивный режим разработки с ограничением до двух worker-процессов
- `npm run test:unit:serial` — последовательный прогон для диагностики нестабильного теста
- `npm run test:integration` — последовательный набор интеграционных frontend-тестов
- `npm run test:integration '--' src/components/Accounts/InstallmentPlanner.integration.test.tsx` — выбранный integration-файл для разработки; можно перечислить несколько точных путей
- `npm run test:integration '--' --help` — допустимые параметры; неизвестный путь или флаг завершает команду ошибкой

Чистые проверки утилит и файловых контрактов выполняются в лёгком Node-окружении; компонентные и браузерные сценарии продолжают использовать `jsdom`.

Во время правок запускайте ближайший unit/component-файл, например `npx vitest run src/utils/reportPeriod.test.ts --maxWorkers=1`, или явно выбранные integration-файлы. Без аргументов `npm run test:integration` проверяет весь набор. Проверенные компоненты могут запускаться в двух изолированных процессах, остальные файлы выполняются последовательно. Для диагностики есть `npm run test:integration -- --serial`. Команда поддерживает `--reporter` и отвергает каталоги, glob-фильтры и `-t`/`--testNamePattern`, чтобы ошибочный выбор не превратился в успешный пропущенный прогон. Перед окончательной передачей или выпуском нужен полный применимый [quality gate](docs/quality-gates.md), а не результат выбранного файла. `npm ci` требуется при подготовке зависимостей, не перед каждым неизменным повтором теста.

### Backend скрипты

- `BackgroundServices__Enabled=false Email__Enabled=false dotnet run` — локальный старт API из каталога `backend` (Bash), после подготовки почты и копии БД
- `dotnet build backend/PayPlanner.Api.sln -c Release` — сборка из корня репозитория
- `dotnet test backend/PayPlanner.Api.Tests/PayPlanner.Api.Tests.csproj -c Release --filter "FullyQualifiedName~TaskBillingConcurrencyTests"` — пример адресной проверки после задания безопасной локальной среды ниже
- `dotnet ef ... --project backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj --startup-project backend/PayPlanner.Api.csproj --context PaymentContext` — миграции SQLite из корня репозитория; для PostgreSQL выберите `PostgreSqlPaymentContext`

Перед локальными backend-проверками явно задайте оба флага (PowerShell); настройки копии БД также должны быть изолированы по разделу [локальной почты](#локальная-почта-и-копия-бд):

```powershell
$env:BackgroundServices__Enabled = "false"
$env:Email__Enabled = "false"
```

Для повторения тестов на неизменных исходниках после успешной сборки используйте ту же конфигурацию/output и `--no-build --no-restore`. При изменении C#, конфигурации или зависимостей сначала пересоберите затронутые проекты. Сам `--filter` не отменяет сборку. Полный выпускной backend проверяется в Release; необходимые PostgreSQL/browser-проверки и обязательный CI описаны в [quality gates](docs/quality-gates.md) и [workflow](.github/workflows/deploy.yml). Адресный прогон их не заменяет.

## Вход и сеансы

- В профиле пользователь выбирает лимит бездействия, PIN, ежедневный вход, часы доступа, доверенные браузеры, число активных сеансов и второй фактор. Личные ограничения изначально выключены. Ужесточённые администратором правила нельзя отменить в профиле.
- Часы доступа задаются внутри суток в часовом поясе профиля. Начало входит в интервал, конец исключается. Если заданы часы доступа или ежедневный вход, смена часового пояса завершает все сеансы этого пользователя. PIN снимает только блокировку по бездействию в той же вкладке. После перезагрузки заблокированной страницы, окончания разрешённого времени или отзыва нужен новый вход. Для настройки PIN, доверия и второго фактора войдите заново, если с входа прошло 15 минут.
- При блокировке по PIN можно оставить последние правки открытого счёта из раздела «Счета» в памяти вкладки или сбросить их. По умолчанию включено восстановление в том же сеансе с прежними правами. Браузер запоминает только режим для текущего пользователя. Если хранилище недоступно, правки сбрасываются.
- Код из приложения и одноразовые резервные коды применяются также при внешнем входе. Сохраните резервные коды вне CRM. Хранилище ключей ASP.NET Data Protection должно переживать обновление и восстановление сервера. Не переносите рабочие секреты в тестовые среды.
- Администратор видит служебные события в центре безопасности. Время входа, осмысленная активность вкладки и изменение записи в журнале дела имеют разный смысл. Для ранее открытого сеанса продление фиксируется отдельно. Время между событиями не показывает длительность работы. Общий IP или похожие браузеры не доказывают, кто работал. Идентификатор браузера связан со случайным cookie и меняется после очистки данных сайта.
- Проверяйте на двух учебных профилях в одном и разных браузерах. Сверяйте старый вход и его продление, отзыв одного сеанса и выход со всех устройств, границы времени, просмотр после блокировки, получение уведомлений и принадлежность черновиков. Старые черновики счетов и актов без владельца не присваиваются текущему пользователю.

## Карточка клиента: раздел «Счета»

### Как работает сейчас

- Раздел `Счета` в карточке клиента работает **без локальных фильтров по дате/статусу/поиску**.
- Таблица загружается по `clientId` и типу `Income`, то есть показывает полную историю счетов клиента.
- Сохранены служебные действия интерфейса:
  - сортировка колонок,
  - пагинация,
  - кнопка ручного обновления.

### Как считается сводка

Верхний блок сводки в карточке клиента состоит из 3 карточек:

1. `Не оплачено всего` — bucket `pending`.
2. `Не оплачено в срок` — bucket `overdue`.
3. `Оплачено` — bucket `paid`.

Источник данных — API `GET /api/invoices/summary`.

### Как считаются бакеты просрочки (aging)

Дополнительно API возвращает структуру `OverdueAging` с разбиением просроченных сумм по диапазонам дней:

- `0–10`
- `11–30`
- `31–60`
- `61–90`
- `91+`

Логика:

- в расчет попадают только счета со статусом `Overdue`;
- число дней просрочки считается как разница между текущей датой (`UTC Date`) и датой оплаты счета (`due date` = `Payment.Date`);
- каждая сумма попадает в один соответствующий диапазон;
- `Total` в `OverdueAging` — это сумма всех aging-бакетов.

## Проверки и выпуск

Используйте `npm run lint` и `npm run typecheck` для приложения и инструментов. Корневой `tsc --noEmit` пропускает исходники. Для исправлений сохраняйте проверки ошибок, финансовых правил, прав и конкурентных операций. Условия повторного использования результатов, безопасная настройка PostgreSQL и браузеров, а также команды для машин с ограниченной памятью приведены в [порядке проверок](docs/quality-gates.md).

Для изменений, заметных пользователю, соблюдайте [правила «Что нового»](docs/release-note-policy.md). При выпуске сверяйте GitHub Actions и установленный SHA по [регламенту](docs/deploy-runbook.md), включая проверку резервирования, восстановления, ключей и файлов. Для развития продукта сверяйте ручную приёмку и открытые решения по активным блокам. Датированные отчёты не подтверждают состояние текущего выпуска.

## Частые проблемы

- **CORS**: при старте фронта/бэка на разных портах настройте CORS в API.
- **ENV**: Vite видит только переменные, начинающиеся с `VITE_*`.
- **Миграции**: после изменения моделей добавляйте EF migration и проверяйте startup на локальной БД; приложение применяет миграции при старте.

## Лицензия

© 2025, PayPlanner. Все права защищены. Контакты: <ilel@list.ru>.
