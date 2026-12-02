#!/bin/sh
# Dos modos: docker run <imagen> worker | migrate
#   migrate  aplica migraciones de la base de settlement y termina (initContainer o Job)
#   worker   consumidor de Kafka + HTTP de salud y saldo
set -eu
case "${1:-worker}" in
  migrate) exec node dist/src/migrate.js ;;
  worker)  exec node dist/src/main.js ;;
  *)       exec "$@" ;;
esac
