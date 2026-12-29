# M3 Expressive Clock

Минималистичный виджет-плазмоид для KDE Plasma 6 с таймером, будильником и секундомером в стиле Material 3 Expressive (в пару к `m3-expressive-tasks`).

## Возможности
- Та же тональная палитра Material 3 Expressive из 8 цветов с автоподстройкой под светлую/тёмную тему KDE
- **Таймер** — кольцевой индикатор прогресса, ввод времени прямо по клику на цифры (`1:30`, `5м 30с`, `10`), звук и уведомление по завершении
- **Будильник** — сегментированный список, ввод времени с клавиатуры или колесом мыши, подпись, одноразовый повтор (`+5м`), уведомление и резервный звуковой сигнал (`complete.oga`) при ошибке основного звука
- **Секундомер** — точность до сотых секунды и сегментированный список кругов
- Навигация с клавиатуры (`Tab`, `Enter`, `Space`), метаданные `Accessible` для экранных дикторов и автоматический контраст палитры в светлой/тёмной теме
- Сохранение палитры, пресета таймера и будильников в `~/.local/share/m3-expressive-clock/state.json`

## Установка
Требуется `kpackagetool6` и `flock` (util-linux).
```bash
./install.sh
```

После установки добавь **M3 Expressive Clock** на рабочий стол KDE Plasma 6 или запусти в отдельном окне:
```bash
plasmawindowed m3expressiveclock
```

## Проверка
```bash
node tests/check_logic.mjs
node tests/check_storage.mjs
node tests/check_timer_sync.mjs
node tests/check_qml.mjs
node tests/check_install.mjs
node tests/check_install_rollback.mjs
QT_QPA_PLATFORM=offscreen /usr/lib/qt6/bin/qmltestrunner -input tests/tst_card.qml
/usr/lib/qt6/bin/qmllint -I /usr/lib/qt6/qml --unqualified disable contents/ui/M3Palette.qml contents/ui/SegmentCard.qml contents/ui/main.qml
```

## Лицензия
GNU General Public License v3.0 or later — см. [LICENSE](LICENSE).
