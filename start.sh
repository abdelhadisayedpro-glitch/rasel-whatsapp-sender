#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "============================================"
echo "  راسل واتساب - تشغيل تلقائي"
echo "============================================"

# إضافة اختصار 'wa' في Termux تلقائياً مرة واحدة فقط
if [ -n "${HOME:-}" ] && [ -d "$HOME" ] && [ -n "${TERMUX_VERSION:-}" ]; then
  BASHRC="$HOME/.bashrc"
  ALIAS_LINE="alias wa='cd \"$SCRIPT_DIR\" && bash start.sh'"
  touch "$BASHRC"
  if ! grep -q "alias wa=" "$BASHRC" 2>/dev/null; then
    printf '\n# Rasel WhatsApp quick launcher\n%s\n' "$ALIAS_LINE" >> "$BASHRC"
    echo "⚡ تم إضافة اختصار التشغيل السريع: اكتب (wa) في أي مرة لتشغيل التطبيق!"
  fi
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  echo "✅ تم تفعيل termux-wake-lock لمنع توقف التطبيق في الخلفية."
fi

if [ ! -d "node_modules" ]; then
  echo "📦 جاري تثبيت المكتبات..."
  npm install --omit=dev
fi

echo ""
echo "🚀 افتح Chrome على: http://localhost:3000"
echo "💡 لإيقاف التطبيق اضغط CTRL + C"
echo ""

npm start
