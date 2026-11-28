#!/bin/bash
# Installe career-ops sur un Mac (Intel ou Apple), sans Homebrew ni droits administrateur.
# Tout va dans ~/Candidature : outils (Node, GitHub CLI, Claude Code), dépôts career-ops et career-data.
# Usage : bash install-mac.sh <compte-github>
# Relançable sans risque : chaque étape déjà faite est sautée.
set -euo pipefail

COMPTE="${1:-}"
if [ -z "$COMPTE" ]; then echo "Usage : bash install-mac.sh <compte-github>"; exit 1; fi

BASE="$HOME/Candidature"
TOOLS="$BASE/.outils"
mkdir -p "$TOOLS/bin"
cd "$BASE"
etape() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

case "$(uname -m)" in
  x86_64) NODE_ARCH=x64; GH_ARCH=amd64 ;;
  arm64)  NODE_ARCH=arm64; GH_ARCH=arm64 ;;
  *) echo "Processeur non pris en charge : $(uname -m)"; exit 1 ;;
esac

etape "1/8 git (outils en ligne de commande d'Apple)"
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || true
  echo "Une fenêtre d'Apple s'est ouverte : cliquez sur « Installer », attendez la fin, puis relancez ce script."
  exit 0
fi
git --version

etape "2/8 Node (version LTS 22) dans $TOOLS"
if [ ! -x "$TOOLS/node/bin/node" ]; then
  SUMS="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)"
  LIGNE="$(printf '%s\n' "$SUMS" | grep "darwin-$NODE_ARCH.tar.gz$")"
  FICHIER="$(printf '%s' "$LIGNE" | awk '{print $2}')"
  ATTENDU="$(printf '%s' "$LIGNE" | awk '{print $1}')"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$FICHIER" -o "$TOOLS/node.tar.gz"
  OBTENU="$(shasum -a 256 "$TOOLS/node.tar.gz" | awk '{print $1}')"
  if [ "$OBTENU" != "$ATTENDU" ]; then echo "Somme de contrôle de Node incorrecte : arrêt."; exit 1; fi
  rm -rf "$TOOLS/node"; mkdir -p "$TOOLS/node"
  tar -xzf "$TOOLS/node.tar.gz" -C "$TOOLS/node" --strip-components=1
  rm -f "$TOOLS/node.tar.gz"
fi
export PATH="$TOOLS/node/bin:$TOOLS/bin:$PATH"
node --version

etape "3/8 GitHub CLI (gh) dans $TOOLS"
if [ ! -x "$TOOLS/bin/gh" ]; then
  URL="$(curl -fsSL https://api.github.com/repos/cli/cli/releases/latest | grep -o "https://[^\"]*macOS_$GH_ARCH\.zip" | head -1)"
  [ -n "$URL" ] || { echo "Impossible de trouver GitHub CLI pour ce Mac."; exit 1; }
  curl -fsSL "$URL" -o "$TOOLS/gh.zip"
  rm -rf "$TOOLS/gh-tmp"; mkdir -p "$TOOLS/gh-tmp"
  unzip -q "$TOOLS/gh.zip" -d "$TOOLS/gh-tmp"
  cp "$(find "$TOOLS/gh-tmp" -type f -path '*/bin/gh' | head -1)" "$TOOLS/bin/gh"
  chmod +x "$TOOLS/bin/gh"; rm -rf "$TOOLS/gh.zip" "$TOOLS/gh-tmp"
fi
gh --version | head -1

etape "4/8 Connexion à GitHub"
if ! gh auth status >/dev/null 2>&1; then
  echo "Choisissez : GitHub.com, puis HTTPS, puis « Login with a web browser ». Recopiez le code dans la page qui s'ouvre."
  gh auth login --hostname github.com --git-protocol https --web
fi
gh auth setup-git

etape "5/8 Copie des dépôts career-ops et career-data"
[ -d career-ops/.git ]  || git clone "https://github.com/$COMPTE/career-ops.git"
[ -d career-data/.git ] || git clone "https://github.com/$COMPTE/career-data.git"
git -C career-ops pull --ff-only -q || true
git -C career-data pull --ff-only -q || true

etape "6/8 Liaison du code avec vos données, puis dépendances"
printf '../career-data\n' > career-ops/.career-ops-data
( cd career-ops && npm install --no-audit --no-fund )

etape "7/8 Navigateur pour remplir les formulaires"
( cd career-ops && npx playwright install chromium )

etape "8/8 Claude Code dans le Terminal"
if ! command -v claude >/dev/null 2>&1; then
  npm install -g --prefix "$TOOLS/node" @anthropic-ai/claude-code
fi
claude --version || true

# Rendre les outils disponibles dans chaque nouveau Terminal (bash et zsh).
LIGNE_PATH="export PATH=\"$TOOLS/node/bin:$TOOLS/bin:\$PATH\""
for f in "$HOME/.bash_profile" "$HOME/.zprofile"; do
  grep -qF "$TOOLS/node/bin" "$f" 2>/dev/null || printf '\n# career-ops\n%s\n' "$LIGNE_PATH" >> "$f"
done

etape "Vérification"
( cd career-ops && node doctor.mjs --json | head -c 600; echo )
echo
echo "Installation terminée. Pour postuler : ouvrez un nouveau Terminal, puis tapez :"
echo "  cd ~/Candidature/career-ops && claude"
echo "et dites « postule »."
