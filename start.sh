#!/usr/bin/env bash
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
cd "$DIR"

echo "=========================================================="
echo "            VauKash - Start-Assistent                     "
echo "=========================================================="

if command -v docker &> /dev/null && docker compose version &> /dev/null; then
  echo "Docker & Docker Compose gefunden!"
  echo "Starte VauKash im Docker-Container..."
  docker compose up -d --build
  echo ""
  echo "Fertig! Die Anwendung läuft unter: http://localhost:8080"
  echo "Logs anzeigen mit: docker compose logs -f"
  echo "Stoppen mit:      docker compose down"
elif command -v python3 &> /dev/null; then
  echo "Docker nicht installiert. Starte nativ mit Python 3..."
  echo "Die Anwendung läuft unter: http://localhost:8080"
  echo "Beenden mit Strg+C."
  echo ""
  python3 main.py
else
  echo "Fehler: Weder Docker noch Python 3 wurden im System gefunden."
  exit 1
fi
