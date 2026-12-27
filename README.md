# Созвон по ссылке (`sozvon-mini`)

[![Скачано всего](https://img.shields.io/github/downloads/sergeymalinkin/sozvon-mini/total?label=%D1%81%D0%BA%D0%B0%D1%87%D0%B0%D0%BD%D0%BE%20%D0%B2%D1%81%D0%B5%D0%B3%D0%BE&color=5a6b47)](https://github.com/sergeymalinkin/sozvon-mini/releases)
[![GitHub Stars](https://img.shields.io/github/stars/sergeymalinkin/sozvon-mini?label=Stars&color=1e211e)](https://github.com/sergeymalinkin/sozvon-mini)
[![Live](https://img.shields.io/badge/Live-sozvon.malinkin.pro-5a6b47)](https://sozvon.malinkin.pro)
[![License: MIT](https://img.shields.io/badge/License-MIT-5a6b47)](https://opensource.org/licenses/MIT)

Бесплатный веб-сервис видеозвонков по ссылке без регистрации, без рекламы и без VPN — **до 20 участников в одной комнате** (через собственный **LiveKit SFU**), с автоматическим откатом в P2P при локальном запуске.

Живая версия: **[sozvon.malinkin.pro](https://sozvon.malinkin.pro)** · Страница проекта: **[malinkin.pro/projects/#sozvon-web](https://malinkin.pro/projects/#sozvon-web)** · [Поблагодарить и поддержать сервер](https://yoomoney.ru/fundraise/1MEENF7AU7T.261227)

## Возможности

- **До 20 участников в комнате** через **LiveKit SFU** (адаптивный поток и `dynacast` — стабильно работает и на телефонах)
- **Локальный fallback в WebRTC P2P** (до 4 участников), если запускать без LiveKit
- Создание комнаты в один клик с короткой ссылкой `/r/xxxx-xxxx`
- Вход гостей без регистрации и без установки программ
- Показ экрана на лету и встроенный текстовый чат
- **Запись созвона прямо в браузере** (`.webm`): видеосетка всех участников + микс звука сохраняются локально на устройство, на сервер ничего не уходит, все участники видят индикатор записи
- Самодостаточные шрифты (`Source Serif 4`, `Golos Text`, `IBM Plex Mono`) и локальный `livekit-client.umd.min.js` — **ноль внешних CDN**
- Автоматический fallback в режим «только чат / слушатель», если нет камеры или запрещён доступ

## Локальный запуск (P2P-режим)

```bash
npm install
npm start
```

Откройте `http://localhost:8080`.

## Режим LiveKit SFU

Задайте переменные окружения:

| Переменная | Обязательно | Описание |
| --- | --- | --- |
| `PORT` | нет (`8080`) | Порт HTTP/WebSocket сервера |
| `LIVEKIT_URL` | да | Публичный URL LiveKit (например, `wss://sozvon.malinkin.pro`) |
| `LIVEKIT_API_KEY` | да | Ключ LiveKit |
| `LIVEKIT_API_SECRET` | да | Секрет LiveKit для подписи HS256 JWT (через встроенный `node:crypto`) |
| `MAX_PEERS_PER_ROOM` | нет (`20`) | Лимит участников на комнату |
| `TURN_URL` / `TURN_USER` / `TURN_CRED` | нет | Опциональный TURN для P2P-режима |

Сервер сам выдаёт короткоживущие токены через `POST /api/livekit/token` с встроенным rate-limit. Дополнительных npm-зависимостей не требуется.

## Деплой

### На свой VPS (как работает `sozvon.malinkin.pro`)
- LiveKit server (`v1.14.1`) в `systemd` с лимитами памяти/CPU (`MemoryMax=1500M`, `CPUQuota=200%`), порты `7881/tcp` и `7882/udp` (UDP mux).
- Caddy проксирует `/rtc*` на `127.0.0.1:7880`, остальной трафик — на `127.0.0.1:8091`.

### В Google Cloud Run
```bash
gcloud run deploy sozvon-mini \
  --source . \
  --region europe-west1 \
  --allow-unauthenticated \
  --max-instances=1
```

## Лицензия

MIT
