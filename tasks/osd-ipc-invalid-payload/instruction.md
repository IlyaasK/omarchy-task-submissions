`omarchy-shell osd show --help` (and other non-JSON OSD payloads) currently prints `ok` and exits successfully while no OSD appears. The OSD IPC handler silently swallows JSON parse errors and always reports success, so callers cannot tell that a malformed payload was dropped.

Repair `/app/shell/plugins/osd/Osd.qml`:

- `ShellIpc.show(payloadJson)` must reject malformed/non-JSON payloads (for example `--help`, an unterminated object, or non-object JSON values that cannot be used as an OSD payload) by returning a clear non-success error string, not `"ok"`. It must not throw an uncaught exception, and it must not call the OSD `show(...)` path or change the OSD open state for an invalid payload.
- Valid JSON object payloads must keep working: `show(...)` is called once with the existing field mapping/defaults (`icon`, `message`, `value`, `max`, `progressText`, `duration`), and the IPC call returns `"ok"`. Preserve the existing default behavior for an empty payload (`""`) and `{}`.
- Preserve `close()`, `state()`, and `ping()` behavior and results: `close()` returns `"ok"` and closes the OSD, `state()` reflects whether the OSD is open, and `ping()` returns `"ok"`.
- Keep the QML component structure and existing `show(...)` mapping intact; helper functions may be added inside the component if needed.

Environment note: `Osd.qml` is exercised by a Node/JS function-extraction harness (`OsdModel.js` is not provided; Quickshell/Commons/OsdModel are stubbed) and the image provides `node` and `perl`.
