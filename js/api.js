// Llamadas al servidor desde el navegador, con un mensaje que la persona entiende si algo falla en el camino.
const CONNECTION_ERROR = 'No pudimos conectar con el sitio. Inténtalo de nuevo.';
// La copia en GitHub Pages es solo páginas, sin servidor: ahí demo.js responde /api dentro del navegador.
// Para probar la demo en otro lado (un servidor de archivos simple): localStorage 'amiguito-demo' = '1'.
export const DEMO =
  (globalThis.location?.hostname.endsWith('.github.io') ?? false) ||
  globalThis.localStorage?.getItem('amiguito-demo') === '1';
if (DEMO) await import('./demo.js');

// La respuesta como JSON. Si llega otra cosa (la página de error del hosting mientras se reinicia, o no hay servidor),
// lanza CONNECTION_ERROR en vez de "Unexpected token '<'…".
async function readJson(response) {
  try {
    return await response.json();
  } catch {
    throw new Error(CONNECTION_ERROR);
  }
}

// Como fetch, pero si algo falla lanza un error con mensaje para la persona: sin conexión, CONNECTION_ERROR
// (en vez de "Failed to fetch", que cada navegador escribe distinto); con un error del servidor, el que él mandó
// o `fallback`. El error lleva status y code para los casos que deciden según el motivo.
export async function request(url, options, fallback) {
  const response = await fetch(url, options).catch(() => {
    throw new Error(CONNECTION_ERROR);
  });
  if (!response.ok) {
    const result = await readJson(response);
    throw Object.assign(new Error(result.error || fallback), { status: response.status, code: result.code });
  }
  return response;
}
export async function requestJson(url, options, fallback) {
  return readJson(await request(url, options, fallback));
}
// Opciones de fetch para enviar `data` como JSON por POST.
export function jsonPost(data, headers = {}) {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) };
}
// Pase del servidor contra envíos automáticos (sirve una vez); '' sin servidor (se avisa al enviar).
export function fetchPass() {
  return requestJson('/api/pass', { cache: 'no-store' }).then(
    (result) => result.pass || '',
    () => ''
  );
}
