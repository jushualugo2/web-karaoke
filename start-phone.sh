#!/data/data/com.termux/files/usr/bin/bash
# Starts Web Karaoke on an Android phone (Termux).
# Usage: bash start-phone.sh [song folder]   (default: the WebKaraoke folder in internal storage)
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Run:  pkg install nodejs"
  exit 1
fi
if [ ! -d "$HOME/storage/shared" ]; then
  echo "Termux can't see your phone storage yet. Run:  termux-setup-storage"
  echo "then allow the permission and start this script again."
  exit 1
fi

# Keep the phone from sleeping the server while you sing.
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock

node server.js "${1:-$HOME/storage/shared/WebKaraoke}"
