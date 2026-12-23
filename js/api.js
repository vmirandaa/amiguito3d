// Llamadas al servidor desde el navegador, con un mensaje que la persona entiende si algo falla en el camino.
const CONNECTION_ERROR = 'No pudimos conectar con el sitio. Inténtalo de nuevo.';
// La copia en GitHub Pages es solo páginas, sin servidor: ahí demo.js responde /api dentro del navegador.
// Para probar la demo en otro lado (un servidor de archivos simple): localStorage 'amiguito-demo' = '1'.
// Con el almacenamiento bloqueado (cookies bloqueadas), leer localStorage lanza: ahí no es la demo.
function demoFlag() {
  try {
    return globalThis.localStorage?.getItem('amiguito-demo') === '1';
  } catch {
    return false;
  }
}
export const DEMO = (globalThis.location?.hostname.endsWith('.github.io') ?? false) || demoFlag();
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
// o `fallback`. El error lleva status, code y current (lo que hay guardado, si otro lo cambió) para los casos que deciden según el motivo.
export async function request(url, options, fallback) {
  const response = await fetch(url, options).catch(() => {
    throw new Error(CONNECTION_ERROR);
  });
  if (!response.ok) {
    const result = await readJson(response);
    const { code, current } = result;
    throw Object.assign(new Error(result.error || fallback), { status: response.status, code, current });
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
function fetchPass() {
  return requestJson('/api/pass', { cache: 'no-store' }).then(
    (result) => result.pass || '',
    () => ''
  );
}
// Lo usan generar (creador) y el formulario de contacto. Pide el pase al abrir la página y devuelve
// send(makeRequest), que llama makeRequest(cabeceras) con el pase y lo que agregue `extraHeaders` (js/turnstile.js). Si el servidor rechaza el pase (vencido, por ejemplo tras reiniciarse,
// o ya usado), pide otro, espera a que valga (no se acepta en sus primeros 4 s) y reintenta una vez. Al terminar pide
// uno nuevo: cada pase sirve una vez.
export function passSender(extraHeaders = async () => ({})) {
  let pass = '';
  const refresh = async () => {
    pass = await fetchPass();
  };
  refresh();
  return async (makeRequest) => {
    if (!pass) await refresh();
    const attempt = async () => makeRequest({ 'x-amiguito-pass': pass, ...(await extraHeaders()) });
    try {
      return await attempt().catch(async (error) => {
        if (error.status !== 403 || error.code !== 'pass') throw error;
        await refresh();
        await new Promise((resolve) => setTimeout(resolve, 4500));
        return attempt();
      });
    } finally {
      refresh();
    }
  };
}
