# Panel de reservas

The shop owner signs in on `admin.html` itself (the login form shows when there is no session), which lists every order with stats, state filters and search, lets them change an order's state, view the customer's photos, and view or download the 3D model.

## Sub-features

- `admin-login` signs in with the test account and redirects to `admin.html`.
- `admin-login-wrong` rejects a wrong password with a message in `#login-message`.
- `admin-list` shows the seed order card with code, size, pet and customer.
- `admin-status` changes the state through the card's combobox and saves it.
- `admin-search` filters cards by name, email, code or pet.
- `admin-photos` opens the customer's photo.
- `admin-model` opens the model dialog and downloads the `.glb`.
- `admin-stats` shows `Reservas en <mes>`, `Reservas en 4 semanas` and `Vistas previas en <mes>` with approximate credits (from `pedidos/vistas-previas-<YYYY-MM>.jsonl`).
- `admin-shipping` shows the `Envío` editor (`Empresa de envío`, `Número de seguimiento`, button `Guardar el envío de la reserva <code>`) on cards with status `pagada` or `enviada` (so it can be filled before the "va en camino" email).
- `admin-notes` saves `Notas internas (solo las ves tú)` with button `Guardar la nota de la reserva <code>`; never shown to the customer.
- `admin-csv` `Descargar CSV` downloads the visible (filtered + searched) orders as `reservas-amiguito3d-<fecha>.csv`; disabled when nothing is visible.
- `admin-gift` shows a `Regalo` block on gift orders.
- `admin-status-mail` a change to a state with a customer email (`STATUS_MAIL` in `js/rules.js`) sends a notice after replying; off in this instance (`SMTP_PASS` empty), so only check that the change still saves.
- `admin-logout` ends the session with `Salir`.

## How to get to it (user POV)

- Open `/admin.html` (Mi pedido no longer has an `Administrador` tab).
- With an active session, `/admin.html` directly.

## Driving it with the built-in browser

Preconditions:

- Doctor is all `ok`. Get the password with `bash .claude/skills/verify-amiguito/scripts/amiguito.sh creds` and type it into the field; do not echo it into chat or evidence.

- **Sign in.** `navigate` to `http://127.0.0.1:4180/admin.html`; `#login-message` reads `Ingresa con tu usuario y tu clave.` Type `verify-admin` into `Usuario`, the password into `Clave`, click `Ingresar al panel`. The page reloads and `#admin-board` is visible. `Salir` reloads `admin.html` showing the login form again.
- **List.** `#admin-orders` contains one `.order-tile` (a summary card) with `F-0000C0DE`, `Cliente Prueba` and `data-status="nueva"`. Hovering it (or tabbing into it) shows the rest and the button `Vista detallada de la reserva F-0000C0DE`; on a touch screen everything is always shown.
- **Detail.** Every step below (state, photos, 3D, shipping, notes) happens in the full `.order-card`, which exists only while `#order-dialog` is open: hover the card and click `Vista detallada…` first. While it is open, `#board-message` moves inside the dialog; `Cerrar` or Esc puts it back. Close the dialog before searching or filtering.
- **Change state.** Replace `window.confirm` first (see Gotchas). Use `form_input` on combobox `Estado de la reserva F-0000C0DE` with `fabricacion`. `#board-message` reads `Reserva F-0000C0DE marcada como en fabricación.` and the card's `data-status` is `fabricacion`.
- **Second view.** `curl /api/tracking` for the seed pair returns `"status":"fabricacion"`; `.verify/run-4180/pedidos/estados.json` has the code. States only move forward (the server answers 409 otherwise), so do **Shipping** first, in `pagada`, and this one after; to get `nueva` back, `stop` + `start`.
- **Search.** Type `Toby` in `Buscar reservas`: one card. Type `zzz`: `No hay reservas que coincidan…`.
- **Photos and model.** `find` "Ver foto 1" and click it: the photo shows. Click the card's view button (accessible name `Ver en 3D la reserva F-0000C0DE`): `#model-dialog` opens and `#model-dialog-status` has no error. The download button (`Descargar el modelo de la reserva F-0000C0DE`) triggers a `GET /api/admin/model/F-0000C0DE` 200.
- **Shipping.** Set the seed to `pagada`: the card shows `Envío`. Fill `Empresa de envío` / `Número de seguimiento`, click `Guardar el envío de la reserva F-0000C0DE`: `#board-message` reads `Envío de la reserva F-0000C0DE guardado.`; `/api/tracking` now has `shipping` ; Mi pedido shows both lines once the order is `enviada`. Changing to `enviada` without a number asks a different `window.confirm` (`Sin número de seguimiento todavía no se avisa al cliente…`).
- **Notes.** Type in the card's notes box, click `Guardar la nota de la reserva F-0000C0DE`; reload the panel and the text is still there; `/api/tracking` does not contain it. If another session saved a different note (or shipping) in between, saving answers 409 and `#board-message` shows what is stored; saving again replaces it.
- **CSV.** Click `Descargar CSV`. The browser pane saves it outside the repo and where depends on the run: it has landed on the user's Desktop as `reservas-amiguito3d-<fecha>.csv`, and also in `C:\Users\Admin\Downloads\` as a `<uuid>.tmp` that never got its name (a save dialog the tools cannot see). Look in both, read it as proof, copy it into the evidence folder, then delete it so the run leaves nothing behind.
- **Proof.** Screenshot of the board before and after the state change, the curl second view, `estados.json` copy.

## Gotchas

- Without `ADMIN_USER`/`ADMIN_PASSWORD` the panel answers 503; `amiguito.sh start` always sets test ones, so a 503 means you are not on this skill's instance.
- The session cookie lives in the browser pane. A run that starts while still signed in goes straight to the board instead of the form; click `Salir` first to prove login.
- The photo exists only if `fotos-prueba/corgi-800.jpg` was present at start (that folder is gitignored). Without it, `admin-photos` is reported as not verified.
- Status changes, shipping and notes persist in the run's `estados.json` until `stop`.
- The server deletes photos of `cancelada`/`enviada` orders after a while (`purgeOldPhotos`, at start and hourly); the card then says `Sin fotos: se borraron el …`. A fresh seed is never old enough to trigger it.
- Changing to `pagada`, `fabricacion`, `enviada` or `cancelada` first asks `window.confirm` ("Se avisará por correo al cliente…"); Cancel puts the combobox back and saves nothing. The native dialog blocks the browser tools: before `form_input`, replace `window.confirm` with a function that records the question and returns the answer you choose, and say so in the evidence.
- Mi pedido shows the shipping lines only while the order is `enviada`.
