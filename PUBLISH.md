# Публикация на GitHub

Всё готово к загрузке: репозиторий инициализирован, два коммита сделаны,
ветка `main`, remote настроен на `https://github.com/Buffalo3186/resilient.git`.
Осталась одна вещь, которую могу сделать только вы — **войти в GitHub**:
токена в системе нет, а интерактивный вход требует вашего браузера.

## Шаг 1. Создать репозиторий на GitHub

Откройте [github.com/new](https://github.com/new) и заполните:

| Поле | Значение |
|---|---|
| Repository name | `resilient` |
| Description | Транспорт с повторами и адаптеры блокчейнов |
| Видимость | **Public** — иначе `npm publish` не свяжет пакеты с репозиторием |
| Initialize this repository | **ничего не отмечать** |

Пункт «Initialize this repository» важен: если добавить README или `.gitignore`,
на GitHub появится коммит, которого нет локально, и первый `push` будет отклонён.

## Шаг 2. Войти в GitHub

Откройте терминал в каталоге `C:\Пенсия\resilient` и выполните:

```powershell
C:\Пенсия\.tools\gh\bin\gh.exe auth login
```

Что выбрать в диалоге:

| Вопрос | Ответ |
|---|---|
| What account do you want to log into? | **GitHub.com** |
| Preferred protocol for Git operations? | **HTTPS** |
| Authenticate Git with your GitHub credentials? | **Yes** |
| How would you like to authenticate? | **Login with a web browser** |

CLI покажет одноразовый код вида `XXXX-XXXX` — скопируйте его, нажмите Enter,
введите код в открывшемся браузере. После подтверждения доступ вернётся
в терминал.

Альтернатива без браузера — вход по токену. Создайте его на
[github.com/settings/tokens](https://github.com/settings/tokens) с правом `repo`
и выполните:

```powershell
C:\Пенсия\.tools\gh\bin\gh.exe auth login --with-token
```

Токен вводится в стандартный ввод, поэтому удобнее так:

```powershell
"github_pat_ВАШ_ТОКЕН" | C:\Пенсия\.tools\gh\bin\gh.exe auth login --with-token
```

## Шаг 3. Загрузить репозиторий

```powershell
cd C:\Пенсия\resilient
C:\Пенсия\.tools\gh\bin\gh.exe auth setup-git
C:\Пенсия\.tools\PortableGit\cmd\git.exe push -u origin main
```

Или всё сразу одной командой — она создаст репозиторий и загрузит код:

```powershell
cd C:\Пенсия\resilient
C:\Пенсия\.tools\gh\bin\gh.exe repo create resilient --public --source=. --push
```

## Шаг 4. Проверить

```powershell
C:\Пенсия\.tools\gh\bin\gh.exe repo view Buffalo3186/resilient --web
```

## Дальше

- **GitHub Pages со стендом.** В настройках репозитория: Settings → Pages →
  Source: **GitHub Actions**, затем добавить workflow с `actions/upload-pages-artifact`
  и `actions/deploy-pages`, указав каталог `demo`. Ещё понадобится пересобрать
  `demo/vendor/resilient.js` в CI: он в `.gitignore`, потому что генерируется.

- **Публикация пакетов.** После появления репозитория:

  ```powershell
  cd packages\rpc    ; npm publish
  cd ..\chains       ; npm publish
  ```

  Порядок важен: `chains` зависит от `rpc`. `publishConfig` уже проставлен,
  scope-пакеты уйдут как публичные.

## Что уже проверено

| Проверка | Результат |
|---|---|
| Тесты | 134 (46 в `rpc`, 88 в `chains`) |
| Полный конвейер | `pnpm run verify` — 5 этапов, все зелёные |
| Живые тестнеты | 23 из 23, три сети за 4 запроса |
| Упаковка | архивы собираются, ставятся в чистый проект, типы видны |
| Метаданные | `publishConfig`, `repository`, `author`, `bugs`, `LICENSE` |
| Автор коммитов | `Buffalo3186` — совпадает с реальным аккаунтом |

## Если `push` отклонён

**`failed to push some refs`** — на GitHub есть коммит, которого нет локально.
Значит, репозиторий создан с README. Удалите его на GitHub или выполните:

```powershell
C:\Пенсия\.tools\PortableGit\cmd\git.exe pull --rebase origin main
C:\Пенсия\.tools\PortableGit\cmd\git.exe push -u origin main
```

**`could not lock config file`** — глобальный `~/.gitconfig` защищён.
Это не мешает работе: все нужные настройки лежат в `.git/config` самого
репозитория. Если понадобится править глобальные, запустите терминал
от имени администратора.

**`Permission denied` при обращении к временному каталогу** — git пишет
служебные файлы в `%TEMP%`. Проверьте, что каталог доступен на запись.
