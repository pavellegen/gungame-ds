#!/bin/sh
# A dedicated GunGame server on Mac or Linux: puts the server's files into ~/gg-server and starts it.
#   curl -fsSL https://raw.githubusercontent.com/pavellegen/gungame-ds/main/install.sh | sh
# Again later: ~/gg-server/gg-server   (the same line as above also updates the server's files, the settings stay)
# Another folder: GG_DIR=/путь  before sh.  Needs Node.js 22 or newer (npm comes with it); no browser.
set -e
KIT="${GG_KIT:-https://raw.githubusercontent.com/pavellegen/gungame-ds/main}"
DIR="${GG_DIR:-$HOME/gg-server}"

V=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$V" -lt 22 ]; then
  echo "Нужен Node.js 22 или новее (сейчас: $(node -v 2>/dev/null || echo 'не установлен'))."
  echo "  Mac:            https://nodejs.org (кнопка LTS) или brew install node"
  echo "  Ubuntu, Debian: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt-get install -y nodejs"
  echo "Потом запустите эту же команду ещё раз."
  exit 1
fi

mkdir -p "$DIR"; cd "$DIR"
echo "Скачиваю сервер в $DIR …"
for f in gg-server.mjs gg-game.mjs package.json package-lock.json README.md; do
  curl -fsSL "$KIT/$f" -o "$f.part"; mv "$f.part" "$f"
done
npm ci --omit=dev --no-audit --no-fund --loglevel=error
printf '#!/bin/sh\ncd "$(dirname "$0")" && exec node gg-server.mjs "$@"\n' > gg-server; chmod +x gg-server
echo "Готово. Следующий запуск: $DIR/gg-server"
# the script itself came through a pipe: the server gets the terminal for its questions and its panel
if (exec </dev/tty) 2>/dev/null; then exec node gg-server.mjs </dev/tty; else exec node gg-server.mjs; fi
