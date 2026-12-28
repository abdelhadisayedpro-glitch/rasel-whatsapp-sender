#!/usr/bin/env bash
set -e

echo "============================================"
echo "  راسل واتساب - تشغيل تلقائي"
echo "============================================"

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  echo "✅ تم تفعيل termux-wake-lock لمنع توقف التطبيق في الخلفية."
fi

if [ ! -d "node_modules" ]; then
  echo "📦 جاري تثبيت المكتبات..."
  npm install --omit=dev
fi

echo ""
echo "🚀 افتح المتصفح على: http://localhost:3000"
echo "💡 لإيقاف التطبيق اضغط Ctrl + C"
echo ""

npm start
