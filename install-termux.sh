#!/usr/bin/env bash
set -e

REPO_URL="${1:-https://github.com/abdelhadisayedpro-glitch/rasel-whatsapp-sender.git}"
DIR_NAME="rasel-whatsapp-sender"

echo "============================================"
echo "  تثبيت راسل واتساب على أندرويد (Termux)"
echo "============================================"

if command -v pkg >/dev/null 2>&1; then
  echo "📥 تحديث الحزم وتثبيت Node.js و Git..."
  pkg update -y && pkg upgrade -y
  pkg install -y nodejs git
fi

if [ -d "$DIR_NAME/.git" ]; then
  echo "🔄 المشروع موجود بالفعل، جاري تحديثه..."
  cd "$DIR_NAME"
  git pull --ff-only || true
else
  echo "📂 جاري تحميل المشروع..."
  git clone "$REPO_URL" "$DIR_NAME"
  cd "$DIR_NAME"
fi

echo "📦 جاري تثبيت المكتبات (قد يستغرق دقيقة أو دقيقتين)..."
npm install --omit=dev

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
fi

echo ""
echo "✅ تم التثبيت بنجاح!"
echo "🚀 جاري تشغيل التطبيق الآن..."
echo "🌐 افتح Chrome على: http://localhost:3000"
echo ""

npm start
