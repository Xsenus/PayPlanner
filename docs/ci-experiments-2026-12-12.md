# Эксперименты по ускорению проверок от 12 декабря 2026 года

Старые эксперименты сохранены в истории. Их временные задания GitHub Actions, патчи для старых сборок, наборы эталонных времён и сценарии запуска отдельного сервера базы данных не активируются. Сравнение с полным набором тестов выполняется по текущему каталогу сборки.

Для слияния в основную ветку требуются 16 групп серверных тестов, сверка покрытия групп, проверка формата, сборки, браузера, пользовательского интерфейса, файловой системы, пакета и обновления схемы. Итоговая проверка подтверждает успешное завершение каждого задания. Профиль `lane-balanced` остаётся дополнительным способом измерения.

| Ветка | Проверенная ревизия | Решение |
| --- | --- | --- |
| `feature/backend-balanced-scheduling` | [46a5b3f11e](https://github.com/Xsenus/PayPlanner/commit/46a5b3f11e55d8506a4a2d39b95e1e1f3b3f84be) | Оценка длительности групп учтена в планировщике. Дополнительный профиль lane-balanced доступен для сравнения. |
| `feature/backend-slow-groups` | [3b47d445e9](https://github.com/Xsenus/PayPlanner/commit/3b47d445e9f7ec45c57f800e8acec71353f76c5e) | Замеры медленных тестов сохранены в истории. Для выпуска применяется текущий порядок группировки и сверка результата с каталогом. |
| `feature/release-compiler-benchmark` | [748c870b7d](https://github.com/Xsenus/PayPlanner/commit/748c870b7d483a6ace0f68896798de85cd012fed) | Отдельный замер компиляции сохранён в истории. Активен штатный этап сборки. |
| `feature/release-shard-benchmark` | [e28bea0afd](https://github.com/Xsenus/PayPlanner/commit/e28bea0afd8c6d1a3dc047cbf4b6ae7cf5682fdc) | Прототипы упаковки и сверки групп сохранены для анализа. Используется проверка полного покрытия 16 групп. |
| `ci/cases-v2-pilot-report` | [9d1b87d952](https://github.com/Xsenus/PayPlanner/commit/9d1b87d95204c1c9467488e6289d0e5e516dc54c) | Исторические отчёты относятся к старому каталогу тестов. Для текущего каталога проверяются фактические результаты каждой группы. |
| `ci/cases-v2-runner-pilot` | [463b4aa0fe](https://github.com/Xsenus/PayPlanner/commit/463b4aa0fe1719b61c623f73830a69625298f836) | Пилот запуска тестов дел сохранён для сравнения. Активен штатный изолированный запуск. |
| `ci/cases-v2-sqlite-optimization` | [c73cf3dcfa](https://github.com/Xsenus/PayPlanner/commit/c73cf3dcfa82e28178b76532d062ed59f7660aad) | Повторное использование подготовленной базы SQLite для тестов проверяется в рабочих тестах и интеграции PR №128. |
| `ci/full-release-ci-diagnostic` | [c4e559e398](https://github.com/Xsenus/PayPlanner/commit/c4e559e3988565487c1d5f02c40fd2e9d44b9dc0) | Старый диагностический запуск и его каталог оставлены в истории. Выпуск использует текущую диагностику каждой группы. |
| `ci/full-release-ci-pilot` | [cba284c361](https://github.com/Xsenus/PayPlanner/commit/cba284c361df8c595fa182a3818ddaa7005720bc) | Пилот полной проверки заменён штатной сборкой, группами тестов и сверкой их объединения. |
| `ci/full-release-ci-recovery` | [05978e8abb](https://github.com/Xsenus/PayPlanner/commit/05978e8abbd3bd718821297d66aaa08003b37503) | Зафиксированные результаты старых запусков не переиспользуются для подтверждения нового выпуска. |
| `ci/postgres-fixture-profile` | [202fea9433](https://github.com/Xsenus/PayPlanner/commit/202fea943359ac240dabd9ebd106591b28c4bf10) | Профилирование шаблона PostgreSQL сохранено для анализа. Для выпуска используются изолированные тестовые шаблоны. |
| `ci/release-performance-profile` | [1caa9c50a0](https://github.com/Xsenus/PayPlanner/commit/1caa9c50a033a622af79ffff7efb78c59512c554) | Исторические замеры оставлены для сравнения. Для выпуска обязателен полный набор результатов новой ревизии. |
