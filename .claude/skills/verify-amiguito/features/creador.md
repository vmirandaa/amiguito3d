# Creador y reserva

On `crear.html` a visitor uploads one photo ("Foto suelta") or photos by angle, names the pet and species, generates a 3D preview (Tripo), checks it in the viewer, then picks size, finish, extras and quantity and reserves with name and email. The reservation gets an `F-XXXXXXXX` code.

## Sub-features

- `creator-unavailable` shows `La vista previa no está disponible en este momento…` when the 3D service is not configured, in `#generation-state` and, so photo messages cannot hide it, also in `#generate-hint` next to the disabled button.
- `creator-upload` accepts photos in free mode and by angle, with the per-photo size and count limits.
- `creator-generate` runs the preview with the waiting screen and shows the model.
- `creator-order-total` recalculates the total as size, finish, extras and quantity change.
- `creator-reserve` saves the order and shows its code.
- `creator-photo-check` warns (never blocks) when a photo is very dark, blurry or under the minimum side: `#generation-state` reads `La foto se ve muy oscura…`, `…se ve borrosa…` or `…es muy pequeña…`.
- `creator-draft` keeps photos, pet data, order choices and the preview id in IndexedDB (`amiguito-creador` / `borrador`). On reload `#draft-notice` shows `Recuperamos lo que habías avanzado.` (plus `Su vista previa sigue lista.` when the preview is still on the server); `#draft-notice` sits under the two tabs, so it shows on both. `Empezar de cero` asks `window.confirm` first, then clears it. Consent is never restored. A finished reservation clears the draft.
- `creator-gift` checkbox `Es un regalo` reveals `#gift-fields` (`Para quién`, `Dedicatoria`); the order stores `gift`, `giftTo`, `giftMessage`.

## How to get to it (user POV)

- `Crear mi amiguito` in the nav or the home page, or `/crear.html` directly.

## Driving it with the built-in browser

Preconditions:

- Doctor is all `ok`. The default instance has no Tripo key on purpose (unavailable state); `start --fake-tripo` gives the free simulator (generate and reserve).

- **Unavailable state.** `navigate` to `http://127.0.0.1:4180/crear.html`. `#generation-state` shows the "no está disponible" text. After uploading a photo and filling the form, `#generate-model` stays disabled and `#generate-hint` still shows that text.
- **Upload.** Use the upload control in `#generation-form` with `fotos-prueba/corgi-800.jpg` (if present). The file appears in `#file-list`.
- **Generate and reserve.** Needs the instance started with `amiguito.sh start --fake-tripo` (free simulator; the default instance has no key on purpose). Hand the photo to `#reference-images` as `SKILL.md` describes, then use the real UI. The form is a two-part wizard on every screen size (`js/creator/wizard.js`): photos and pet data, the button `Siguiente: cómo la quieres`, then the look options and `Acepto que las fotos…`; wait at least 4 s after load and click `Ver cómo quedaría`. Enter in the name field never generates from part one. With the default 6 s delay the preview is ready in about 10–15 s: `#model-state` reads `Vista previa lista`, `#panel-view` is shown and focus is on the `Su amiguito` tab. Then pick size/finish/extras (the total in `#order-total` updates), fill `Tu nombre`, `Tu correo`, `Tu teléfono`, `Región`, `Comuna` (enabled once a region is picked) and `Calle, número y depto.` (all required) and click `Reservar mi amiguito`: `#order-status` shows `Reserva F-XXXXXXXX recibida…` and focus moves to its `Sigue tu pedido aquí` link. Second view: `/api/tracking` with that code and email, and the line in `.verify/run-<port>/pedidos/pedidos.jsonl`.
- **Gift.** Before reserving, tick `Es un regalo`: `#gift-fields` loses `hidden` and the checkbox has `aria-expanded="true"`. Fill `Para quién` and `Dedicatoria`. After reserving, the order line in `pedidos.jsonl` has `"gift":true` with both texts, and Mi pedido shows `Regalo para …` and `Dedicatoria` in `#tracking-details`.
- **Draft.** After the preview is ready and a size is picked, wait 1 s (saves are debounced 500 ms) and reload. `#draft-notice` is visible, `#draft-text` ends in `Su vista previa sigue lista.`, `#file-list` has the photo again, the size is still checked and `#model-state` reads `Vista previa lista` with no second `POST /api/generate` in `read_network_requests`. The consent box is unticked. The draft also keeps the reservation form: whatever was typed in `Tu nombre`, `Tu correo` and the address fields is back. After a reservation, reload: `#draft-notice` stays hidden.
- **Photo check.** Hand a dark photo (draw a near-black canvas to a JPEG `File`, at least 600 px a side, the minimum before the `es muy pequeña` warning) the same way as the normal photo: `#generation-state` shows the `muy oscura` warning and `#generate-model` is still usable.
- Without `--fake-tripo`, report `creator-generate`, `creator-order-total` and `creator-reserve` as not verified, reason "needs a preview (start with --fake-tripo)".

## Gotchas

- Since the in-depth Cinematográfica redesign (09-12-2026) the two tabs read `01 Sus fotos` / `02 Su amiguito` (the number is the first `span` of each `.studio-tab`), the wait steps are numbered `01`–`05` by a CSS counter (a `done` step shows `✓` instead), and `#model-stage` is a dark lit stage in both modes. The texts, ids and classes the recipes use did not change.
- Do not set a real key to make this pass. A paid run needs the user's explicit OK in chat for that run, a key they provide, and `stop`/`start` with `TRIPO_API_KEY` exported; `amiguito.sh start` would still force it empty, so that run is a manual variant to agree with the user first.
- A reservation from a paid run would also send real emails if SMTP were on; this instance forces `SMTP_PASS` empty.
- The page asks the server for a one-use pass on load and refuses to generate in the first 4 seconds; a scripted submit that is too fast fails on purpose.
- Hidden field `#website` is a bot trap. Never fill it.
- The draft lives in the browser pane's IndexedDB for origin `127.0.0.1:<port>` and survives `stop`/`start` of the instance. Click `Empezar de cero` (replace `window.confirm` first, it blocks the tools) or reserve at the end of a run so the next run starts empty; a leftover draft whose preview id the new server no longer knows restores the photos silently without the preview.
- Each preview the 3D service accepted appends a line to `.verify/run-<port>/pedidos/vistas-previas-<YYYY-MM>.jsonl` (one file per month; the panel's monthly count reads the current one). Rejected submissions give the quota back and write nothing.
- A blocked wizard step shows `Falta <lo que falta> para seguir.` in `.wizard-hint` (same rules as `#generate-hint`, from `missingSteps()` in `js/creator/shared.js`).
- If the connection drops while waiting for the preview, the poll retries (up to 6 failures in a row). If it still gives up, `#generation-state` says to reload, and the draft keeps the preview id so the reload resumes it without paying again.
- `find` lists both checkboxes as `checkbox "on"` (the consent one in `#generation-form` comes first, `#order-gift` second); pick them by order or by `#id`, not by that name.
