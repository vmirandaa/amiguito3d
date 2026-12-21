# Portada

The home page (`index.html`) follows the Cinematográfica direction: a pinned hero with the turning sample figure under a blue light, a pinned "how it works" track, a gallery band, photo tips, sizes drawn to scale with prices from `data/catalog.json`, FAQ with the contact form and a closing call. Scenes move with the scroll (`js/main.js` sets `--p`, `--pin`, `--page`); with reduced motion everything stays still. The site opens in dark mode; the toggle offers light.

## Sub-features

- `home-hero` shows the sample figure from `assets/models/sample-figure.glb` in `#hero-model` (falls back to the illustration without it).
- `home-sizes` renders one `<li>` per size in `#size-row` (8, 10, 12, 15 cm) with prices from the catalog, each with the sample figure scaled by `--scale`; `#size-formats` lists the extra formats.
- `home-theme` switches theme with `#theme-toggle` (label `Modo claro` in the default dark mode, `Modo oscuro` in light).
- `home-cta` links `Crear mi amiguito` to `crear.html`.
- `home-404` an unknown page shows `404.html`.

## How to get to it (user POV)

- Open `http://127.0.0.1:4180/`. Anchors `#como-funciona`, `#galeria`, `#precios`, `#contacto` from the numbered nav (`#la-foto` still exists).

## Driving it with the built-in browser

Preconditions:

- Doctor is all `ok`.

- **Sizes.** `navigate` to `/`, then `/#precios`. `#size-row` text contains `8 cm`, `10 cm`, `12 cm`, `15 cm` and `$17.990`.
- **Theme.** Click `#theme-toggle` (`find` "Modo"). `#theme-label` switches between `Modo oscuro` and `Modo claro`, `localStorage['amiguito-theme']` changes; reload and it stays.
- **CTA.** Click `Crear mi amiguito`. The URL becomes `/crear.html`.
- **404.** `navigate` to `/no-existe`. The page is `404.html`; `curl -s -o /dev/null -w '%{http_code}' -H 'accept: text/html' http://127.0.0.1:4180/no-existe` prints `404`.
- **Proof.** Screenshots of hero and prices in both themes, plus `read_console_messages` with `onlyErrors: true` empty.

## Gotchas

- Prices come from `data/catalog.json`; if they changed, assert against that file, not this list.
- The hero model loads `model-viewer` from a CDN; offline, the hero stays on the illustration. That is a network limit, not a bug.
