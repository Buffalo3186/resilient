# Публикация

Состояние на 12 декабря 2026: **репозиторий опубликован, CI зелёный,
пакеты готовы к публикации**. Осталась одна вещь, которую могу сделать
только вы — войти в npm: токена в системе нет, а `npm login` требует
браузера.

- Репозиторий: https://github.com/Buffalo3186/resilient
- CI: https://github.com/Buffalo3186/resilient/actions

## Что уже сделано

| Шаг | Состояние |
|---|---|
| PortableGit и GitHub CLI установлены | ✓ `C:\Пенсия\.tools` |
| Репозиторий инициализирован, ветка `main` | ✓ |
| 12 коммитов от `Buffalo3186` | ✓ |
| Адрес в `package.json` совпадает с remote | ✓ |
| Репозиторий создан и код загружен | ✓ https://github.com/Buffalo3186/resilient |
| CI на трёх системах и двух версиях Node | ✓ все 7 задач зелёные |
| `publishConfig: access public` | ✓ в обоих пакетах |
| Имена `@resilient/rpc` и `@resilient/chains` | ✓ свободны на npm |

## Шаг 1. Создать аккаунт npm и войти

Если аккаунта нет — зарегистрируйтесь на [npmjs.com/signup](https://www.npmjs.com/signup).
Затем в терминале:

```powershell
cd C:\Пенсия\resilient
npm login
```

Откроется браузер для подтверждения. Проверить вход:

```powershell
npm whoami
```

### Если браузер не открывается

Войдите по токену. Создайте его на [npmjs.com/settings/tokens](https://www.npmjs.com/settings/tokens)
типа **Automation** (он не истекает и не требует второго фактора при публикации),
затем:

```powershell
npm config set //registry.npmjs.org/:_authToken ВАШ_ТОКЕН
npm whoami
```

Токен сохранится в `~/.npmrc`. Этот файл уже в `.gitignore`, так что
в репозиторий он не попадёт.

В этом окружении npm не установлен: он идёт в комплекте с обычным Node,
а здесь урезанная сборка. Используйте `pnpm` — команды те же:

```powershell
C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe `
  C:\Users\andre\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs `
  login
```

## Шаг 2. Опубликовать пакеты

Порядок важен: `@resilient/chains` зависит от `@resilient/rpc`.

```powershell
cd C:\Пенсия\resilient
pnpm run build

cd packages\rpc
pnpm publish --access public --no-git-checks

cd ..\chains
pnpm publish --access public --no-git-checks
```

`--no-git-checks` нужен, если в рабочем каталоге есть незакоммиченные
изменения: pnpm по умолчанию их не пропускает.

## Шаг 3. Проверить

```powershell
npm view @resilient/rpc version
npm view @resilient/chains version
```

Страницы пакетов:

- https://www.npmjs.com/package/@resilient/rpc
- https://www.npmjs.com/package/@resilient/chains

Проверьте установку в чистом каталоге:

```powershell
mkdir C:\temp\проверка; cd C:\temp\проверка
npm init -y
npm install @resilient/rpc @resilient/chains
node -e "const {ChainClient}=require('@resilient/chains'); console.log(typeof ChainClient)"
```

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
