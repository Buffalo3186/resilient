# Публикация

## Готово

Пакеты **опубликованы в npm**:

| Пакет | Версия | Ссылка |
|---|---|---|
| `@resilient-labs/rpc` | 0.1.1 | [npmjs.com/package/@resilient-labs/rpc](https://www.npmjs.com/package/@resilient-labs/rpc) |
| `@resilient-labs/chains` | 0.1.2 | [npmjs.com/package/@resilient-labs/chains](https://www.npmjs.com/package/@resilient-labs/chains) |

Проверено установкой из реестра: **18 из 18**, три сети за 4 HTTP-запроса.

- Репозиторий: https://github.com/Buffalo3186/resilient
- CI: https://github.com/Buffalo3186/resilient/actions
- Организация npm: [resilient-labs](https://www.npmjs.com/org/resilient-labs)

### Почему скоуп не `@resilient`

Имя `resilient` на npm занято другой организацией — при попытке создать
организацию сайт отвечает «The organization name resilient is not available».
Поэтому создана организация `resilient-labs`.

## Что осталось сделать

### 1. Удалить пробные пакеты

При диагностике опубликовались два тестовых пакета:

- `resilient-transport-probe`
- `@buffalo3186/probe2`

Токеном их удалить нельзя: granular-токены с обходом 2FA не имеют права
на удаление. Уберите вручную: **Settings → Packages → выбрать пакет → Delete**,
либо со страницы пакета на npmjs.com.

### 2. Отозвать скомпрометированный токен

Первый токен `resilient-publish` был отправлен в переписку. Он действителен
до 11 марта 2027 года и даёт право записи во все ваши пакеты.

Зайдите на [npmjs.com/settings/buffalo3186/tokens](https://www.npmjs.com/settings/buffalo3186/tokens)
и **удалите все токены, кроме текущего рабочего**. Оставшийся создан
12 декабря около 02:28.

### 3. Поставить тег версии

```powershell
cd C:\Пенсия\resilient
& "C:\Пенсия\.tools\PortableGit\cmd\git.exe" tag -a v0.1.1 -m "Первый выпуск: транспорт и адаптеры блокчейнов"
& "C:\Пенсия\.tools\PortableGit\cmd\git.exe" push origin v0.1.1
```

Затем создайте описание выпуска: **Releases → Draft a new release**,
выберите тег `v0.1.1` и вставьте раздел `0.1.0` из [CHANGELOG.md](CHANGELOG.md).

### 4. Стенд на GitHub Pages

Готового workflow нет: `demo/vendor/resilient.js` в `.gitignore`, потому что
генерируется сборкой. Нужен workflow, который соберёт его в CI.

## Публикация следующих версий

```powershell
# 1. поднять версию в packages/rpc/package.json и packages/chains/package.json
# 2. закоммитить изменения
# 3. проверить и опубликовать

cd C:\Пенсия\resilient
& "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\verify-all.mjs
& "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\publish.mjs
```

Скрипт `publish.mjs` сам проверит вход, убедится, что версии ещё свободны,
соберёт пакеты и опубликует их в правильном порядке.

**Важно:** версия, которая уже ушла в реестр, повторно не публикуется —
при попытке будет `403 You cannot publish over the previously published versions`.
Если так вышло, поднимите версию.

## Разбор сложностей

**`E403 Two-factor authentication required`** — у токена не включён обход 2FA.
При создании granular-токена отметьте **Bypass 2FA**, либо используйте
Classic-токен типа **Automate**.

**`E404 Not Found` при публикации в скоуп** — организации с таким именем
у вас нет. Создайте её на [npmjs.com/org/create](https://www.npmjs.com/org/create)
по бесплатному плану «Unlimited public packages».

**`E_STAGE_REQUIRED`** — токен создан в режиме «stage only» вместо
«publish and stage».

**`ERR_MODULE_NOT_FOUND` после установки из npm** — в собранном коде
остались импорты старого скоупа. Проверяйте, что имя в `import` совпадает
с именем в `dependencies`.

**`ERR_PNPM_BAD_PM_VERSION`** — версия pnpm указана и в workflow, и в
`packageManager`. Должна быть только в `package.json`.

## Особенности этого окружения

| Что | Как обойти |
|---|---|
| `npm` не установлен | Используйте `pnpm` или локальный npm в `C:\Пенсия\.tools\npm-cli` |
| `pnpm` не в PATH | Полный путь: `...\dependencies\pnpm\bin\pnpm.mjs` |
| `~/.gitconfig` защищён | Настройки лежат в `.git/config` репозитория |
| Кириллица в путях | Пути в JSON и YAML пишутся с прямыми слэшами |
| Глобальный конфиг gh | `GH_CONFIG_DIR=C:\Пенсия\.tools\gh-config` |

## История настройки (для справки)

Первый запуск публикации упирался в четыре разные причины по очереди:

1. **Нет npm в PATH** — в этой сборке Node идёт без npm.
2. **403: не включён обход 2FA** у granular-токена.
3. **403 E_STAGE_REQUIRED** — токен создан в режиме «stage only» вместо
   «publish and stage».
4. **404 при публикации в `@resilient`** — организации с таким именем
   у пользователя нет, а имя занято другой организацией.

После создания `resilient-labs` публикация прошла, но установка из реестра
выявила пятый дефект: в собранном `chains` остались импорты старого скоупа.
Он исправлен, выпущена версия 0.1.2.

## Шаг 1. Создать аккаунт npm и войти

Если аккаунта нет — зарегистрируйтесь на [npmjs.com/signup](https://www.npmjs.com/signup).

**Важно:** в этом окружении нет npm — он идёт в комплекте с обычным Node,
а здесь урезанная сборка. Команда `npm login` не сработает: оболочка
ответит «Имя "npm" не распознано». Используйте `pnpm` — у него есть
та же команда входа.

Скопируйте две строки целиком:

```powershell
cd C:\Пенсия\resilient
& "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs" login
```

Дальше pnpm спросит:

| Вопрос | Ответ |
|---|---|
| Username | ваш логин на npm |
| Password | пароль (при вводе не отображается) |
| Email | почта, указанная при регистрации |
| Code | одноразовый код из письма или приложения-аутентификатора |

Токен сохранится в `~/.npmrc`. Этот файл уже в `.gitignore`, в репозиторий
он не попадёт.

### Чтобы не вводить длинный путь каждый раз

Добавьте короткий псевдоним на текущую сессию:

```powershell
function np { & "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs" @args }
np whoami
```

Или сохраните его навсегда в профиль PowerShell:

```powershell
Add-Content $PROFILE "`nfunction np { & 'C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' 'C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs' @args }"
```

### Если браузерный вход не подходит

Создайте токен на [npmjs.com/settings/tokens](https://www.npmjs.com/settings/tokens)
типа **Automation** — он не истекает и не требует второго фактора
при публикации. Затем запишите его прямо в конфиг:

```powershell
$token = "npm_ВАШ_ТОКЕН"
Set-Content "$env:USERPROFILE\.npmrc" "//registry.npmjs.org/:_authToken=$token"
```

Проверка входа в обоих случаях:

```powershell
np whoami
```

Должно вернуть ваш логин на npm.

## Шаг 2. Опубликовать пакеты

Есть скрипт, который делает всё сам: проверяет вход, убеждается, что
версии ещё свободны, собирает пакеты и публикует их в правильном порядке.

```powershell
cd C:\Пенсия\resilient
& "C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\publish.mjs
```

Если что-то не так, он остановится на первом шаге и скажет, что делать.
Посмотреть, что будет сделано, без реальной публикации:

```powershell
& "...\node.exe" scripts\publish.mjs --dry-run
```

### Вручную

Если предпочитаете по шагам — порядок важен, `chains` зависит от `rpc`:

```powershell
cd C:\Пенсия\resilient
np run build

cd packages\rpc
np publish --access public --no-git-checks

cd ..\chains
np publish --access public --no-git-checks
```

`np` — псевдоним из шага 1. Если он не задан, подставьте полный путь
к `node.exe` и `pnpm.mjs`.

`--no-git-checks` нужен, если в рабочем каталоге есть незакоммиченные
изменения: pnpm по умолчанию их не пропускает.

## Шаг 3. Проверить

```powershell
np view @resilient-labs/rpc version
np view @resilient-labs/chains version
```

Страницы пакетов:

- https://www.npmjs.com/package/@resilient-labs/rpc
- https://www.npmjs.com/package/@resilient-labs/chains

Проверьте установку в чистом каталоге:

```powershell
mkdir C:\temp\проверка; cd C:\temp\проверка
np init -y
np add @resilient-labs/rpc @resilient-labs/chains
node -e "const {ChainClient}=require('@resilient-labs/chains'); console.log(typeof ChainClient)"
```

## Шаг 4. Поставить тег версии

После публикации отметьте выпуск в репозитории:

```powershell
cd C:\Пенсия\resilient
& "C:\Пенсия\.tools\PortableGit\cmd\git.exe" tag -a v0.1.0 -m "Первый выпуск: транспорт и адаптеры блокчейнов"
& "C:\Пенсия\.tools\PortableGit\cmd\git.exe" push origin v0.1.0
```

Затем создайте описание выпуска: **Releases → Draft a new release**,
выберите тег `v0.1.0` и вставьте содержимое раздела `0.1.0` из
[CHANGELOG.md](CHANGELOG.md).

## Шаг 4. Стенд на GitHub Pages

Стенд статический, но `demo/vendor/resilient.js` в `.gitignore` — он
генерируется сборкой. Поэтому нужен workflow, который соберёт его в CI.

Создайте `.github/workflows/pages.yml`:

```yaml
name: Стенд

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm run build
      - run: pnpm run build:browser
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: demo
      - id: deploy
        uses: actions/deploy-pages@v4
```

Затем в настройках репозитория: **Settings → Pages → Source: GitHub Actions**.

Стенд будет доступен по адресу `https://Buffalo3186.github.io/resilient/`.

## Возможные сложности

**`ERR_PNPM_BAD_PM_VERSION`** — версия pnpm указана дважды. Она должна
быть только в `package.json` в поле `packageManager`; в workflow
параметр `version` указывать не нужно.

**`EINVAL` при запуске pnpm на Windows** — Node не позволяет запускать
`.cmd` без shell. Скрипт `verify-publish.mjs` это обходит: находит
настоящий JS-файл pnpm и запускает через node.

**`could not lock config file ~/.gitconfig`** — глобальный конфиг защищён
правами. Это не мешает работе: настройки лежат в `.git/config` самого
репозитория. Для правки глобальных нужен терминал от администратора.

**Токен попал в файл внутри репозитория** — уже случалось при настройке.
Файлы учётных данных лежат в `C:\Пенсия\.tools` (вне репозитория),
а `.gitignore` содержит шаблоны `*credentials*`, `.npmrc`, `*.key`, `*.pem`.
