# Установка на чистом Mac

Набор состоит из четырёх частей. Все репозитории приватные, на GitHub у `I1eanch`:

| Часть | Репозиторий | Куда ставится |
|---|---|---|
| База заметок | `I1eanch/second-brain` | папка `~/Documents/Second Brain` |
| Obsidian for Orca — панель базы, граф, проверки, синхронизация | `I1eanch/orca-obsidian-mac` | плагин Orca |
| Excalidraw с поддержкой `.excalidraw.md` | `I1eanch/orca-excalidraw-md` | плагин Orca |
| Web Clipper → Vault — сохраняет страницы прямо в базу | `I1eanch/obsidian-clipper-vault` | расширение Chrome |

## 1. Что нужно заранее

- Orca 1.4.259 или новее.
- `git` и GitHub CLI: `brew install git gh`.
- Node.js 22 (для сборки клипера): `brew install node@22`.
- Google Chrome.

Войдите в GitHub и разрешите git пользоваться этим входом. Без второй команды Orca не сможет скачать приватные плагины:

```sh
gh auth login
gh auth setup-git
```

## 2. База

```sh
gh repo clone I1eanch/second-brain "$HOME/Documents/Second Brain"
```

В Orca добавьте папку `~/Documents/Second Brain` как проект. Без этого заметки не открываются в редакторе Orca, а автосинк некуда привязать.

## 3. Плагин Obsidian for Orca

```sh
orca plugin install I1eanch/orca-obsidian-mac
```

Первый запуск ничего не ставит. Он покажет, какие права просит плагин, и готовую команду с `--approve ap1-…`. Прочитайте список и выполните эту команду.

Дальше в Orca:

1. Откройте панель **Obsidian** в правой боковой панели.
2. Нажмите **Добавить хранилище** и выберите `~/Documents/Second Brain`.
3. Откройте **Синхронизация** → **Автосинк**: отметьте **Включён**, задайте время (сейчас 11:40) и дни недели, нажмите **Сохранить**. Orca попросит подтвердить создание автоматизации «Obsidian sync: Second Brain».

## 4. Excalidraw для `.excalidraw.md`

```sh
orca plugin install I1eanch/orca-excalidraw-md
```

Как и в шаге 3, повторите команду с `--approve ap1-…` из вывода.

Если стоит официальный Excalidraw, выключите его, чтобы рисунки открывал этот:

```sh
orca plugin disable stablyai.orca-excalidraw
```

Когда официальный плагин научится открывать `.excalidraw.md` ([stablyai/orca-plugins#95](https://github.com/stablyai/orca-plugins/pull/95)), можно вернуться на него: `orca plugin enable stablyai.orca-excalidraw` и `orca plugin uninstall i1eanch.excalidraw-obsidian-md`.

## 5. Web Clipper → Vault

```sh
gh repo clone I1eanch/obsidian-clipper-vault "$HOME/Documents/Projects/obsidian-clipper-vault"
cd "$HOME/Documents/Projects/obsidian-clipper-vault"
npm ci
npm run build:chrome
```

В Chrome:

1. Откройте `chrome://extensions` и включите **Режим разработчика**.
2. Нажмите **Загрузить распакованное расширение** и выберите папку `dist` внутри `obsidian-clipper-vault`.
3. Если стоит официальный Obsidian Web Clipper, выключите его, чтобы не путать иконки.
4. В настройках клипера, в блоке **Папка базы**, нажмите **Выбрать папку…** и укажите `~/Documents/Second Brain`. Chrome спросит разрешение на запись — разрешите.

Теперь в меню клипера есть **Сохранить в базу**. Новые заметки попадают во `Входящие/` по правилам базы. Действие, выбранное в меню, становится главной кнопкой.

Шаблоны и настройки официального клипера сами не переносятся. Перенесите их экспортом и импортом в настройках клипера.

## Обновление

- Плагины Orca: `orca plugin update`.
- Клипер: `git pull && npm run build:chrome` в его папке, затем кнопка обновления у расширения в `chrome://extensions`.
- База обновляется сама по расписанию автосинка; вручную — **Синхронизация** → **Синхронизировать сейчас**.
